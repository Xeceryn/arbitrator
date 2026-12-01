import { type SymbolSubscription, WorkerState } from "@arbitrator/contracts";
import { createLogger } from "@arbitrator/logger";
import WebSocket, { type RawData } from "ws";

import {
    bootstrap,
    createOrderbookPublisher,
    onCommand,
    postError,
    postState,
    postSubscribed,
    postUnsubscribed,
} from "../protocol";
import {
    type Book,
    bookFromPush,
    orderTopic,
    parseBook,
    parseCoinIds,
    parseFrame,
    REKU_API_URL,
    REKU_WS_URL,
    restSymbol,
} from "../reku";

const { exchange, threadId, symbols: initialSymbols } = bootstrap();

const logger = createLogger(`arbitrator/sender/worker/${exchange}-${threadId}`);
const publisher = await createOrderbookPublisher(exchange);

const RECONNECT_DELAY_MS = 2000;
/** Phoenix closes a socket that sends no heartbeat for 60 s. */
const HEARTBEAT_INTERVAL_MS = 30_000;
/**
 * At most one book per coin is forwarded to RabbitMQ per interval. Reku pushes
 * the full book on every change, so the latest one is kept and flushed on the
 * next tick (trailing), never dropped: a quiet book would otherwise stay stale.
 */
const SEND_INTERVAL_MS = 1000;
/** Minimum gap between two `/v2/price` refetches for unknown tickers. */
const COIN_IDS_REFRESH_MS = 60_000;
const HTTP_TIMEOUT_MS = 10_000;

type TopicEntry = { cmcId: number; ticker: string };

/**
 * cmcIds the parent currently wants. Set synchronously on subscribe so an
 * unsubscribe that lands while the coin id table is loading wins.
 */
const Wanted = new Set<number>();
/** `order:<rekuId>` -> subscribed coin. */
const Topics = new Map<string, TopicEntry>();
/** Topics joined on the current connection -> their join ref. */
const Joined = new Map<string, string>();
/** Join ref -> topic, awaiting `phx_reply`. */
const PendingJoins = new Map<string, string>();
/** Topics that received a websocket push since their last join (seed is older). */
const Pushed = new Set<string>();
/** Latest unpublished book per topic. */
const Dirty = new Map<string, Book>();

let coinIds = new Map<string, number>();
let coinIdsLoadedAt = 0;
let coinIdsLoading: Promise<void> | undefined;

let socket: WebSocket | undefined;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let shuttingDown = false;
let ref = 0;

const nextRef = (): string => String(++ref);

const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

async function getJson(path: string): Promise<unknown> {
    const response = await fetch(`${REKU_API_URL}${path}`, {
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`GET ${path} -> ${response.status}`);
    return response.json();
}

/** Load the ticker -> Reku coin id table, single-flight and rate limited. */
function loadCoinIds(force = false): Promise<void> {
    if (coinIdsLoading) return coinIdsLoading;
    if (!force && Date.now() - coinIdsLoadedAt < COIN_IDS_REFRESH_MS) {
        return Promise.resolve();
    }
    coinIdsLoading = getJson("/v2/price")
        .then((body) => {
            const ids = parseCoinIds(body);
            if (ids.size === 0) throw new Error("/v2/price returned no coins");
            coinIds = ids;
            coinIdsLoadedAt = Date.now();
        })
        .catch((error: unknown) => {
            logger.error(`coin id load failed: ${errorMessage(error)}`);
        })
        .finally(() => {
            coinIdsLoading = undefined;
        });
    return coinIdsLoading;
}

function send(frame: unknown[]): void {
    if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(frame));
    }
}

function join(topic: string): void {
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (Joined.has(topic) || [...PendingJoins.values()].includes(topic)) return;
    const joinRef = nextRef();
    PendingJoins.set(joinRef, topic);
    send([joinRef, joinRef, topic, "phx_join", {}]);
}

function leave(topic: string): void {
    const joinRef = Joined.get(topic);
    Joined.delete(topic);
    if (joinRef !== undefined)
        send([joinRef, nextRef(), topic, "phx_leave", {}]);
}

/** The socket only pushes on change, so seed a freshly joined book over REST. */
async function seed(topic: string): Promise<void> {
    const entry = Topics.get(topic);
    if (!entry) return;
    try {
        const book = parseBook(
            await getJson(
                `/v2/orderbook?symbol=${encodeURIComponent(restSymbol(entry.ticker))}`,
            ),
        );
        // Unsubscribed meanwhile, or a newer push already arrived.
        if (Topics.get(topic) !== entry || Pushed.has(topic)) return;
        if (!book) {
            postError(`reku has no orderbook for ${entry.ticker}`, [
                entry.cmcId,
            ]);
            return;
        }
        Dirty.set(topic, book);
    } catch (error) {
        logger.warn(`seed ${entry.ticker} failed: ${errorMessage(error)}`);
    }
}

async function subscribe(symbols: SymbolSubscription[]): Promise<void> {
    if (symbols.length === 0) return;
    for (const item of symbols) Wanted.add(item.cmcId);
    const resolve = (item: SymbolSubscription) =>
        coinIds.get(item.symbol.toUpperCase());

    await loadCoinIds(coinIds.size === 0);
    if (symbols.some((item) => resolve(item) === undefined)) {
        // A coin listed after the table was loaded; refetch (rate limited).
        await loadCoinIds();
    }

    const missing: number[] = [];
    for (const item of symbols) {
        if (!Wanted.has(item.cmcId)) continue;
        const coinId = resolve(item);
        if (coinId === undefined) {
            missing.push(item.cmcId);
            continue;
        }
        const topic = orderTopic(coinId);
        Topics.set(topic, { cmcId: item.cmcId, ticker: item.symbol });
        join(topic);
    }

    if (missing.length > 0) {
        postError("reku has no coin id for these symbols", missing);
    }
}

function unsubscribe(symbols: SymbolSubscription[]): void {
    const cmcIds = new Set(symbols.map((item) => item.cmcId));
    for (const cmcId of cmcIds) Wanted.delete(cmcId);
    for (const [topic, entry] of Topics) {
        if (!cmcIds.has(entry.cmcId)) continue;
        Topics.delete(topic);
        Dirty.delete(topic);
        Pushed.delete(topic);
        leave(topic);
    }
    postUnsubscribed([...cmcIds]);
}

function handleReply(joinRef: string | null, payload: unknown): void {
    if (joinRef === null) return;
    const topic = PendingJoins.get(joinRef);
    if (topic === undefined) return;
    PendingJoins.delete(joinRef);

    const status = (payload as { status?: unknown } | null)?.status;
    const entry = Topics.get(topic);

    if (status !== "ok") {
        const detail = JSON.stringify(payload);
        logger.error(`reku join ${topic} rejected: ${detail}`);
        postError(
            `reku join rejected for ${topic}: ${detail}`,
            entry ? [entry.cmcId] : undefined,
        );
        return;
    }

    Joined.set(topic, joinRef);
    // Unsubscribed while the join was in flight.
    if (!entry) {
        leave(topic);
        return;
    }
    Pushed.delete(topic);
    postSubscribed([entry.cmcId]);
    void seed(topic);
}

function handleMessage(raw: RawData): void {
    const frame = parseFrame(raw.toString());
    if (!frame) return;
    const [joinRef, , topic, event, payload] = frame;

    if (event === "phx_reply") {
        handleReply(joinRef, payload);
        return;
    }
    if (event === "phx_error" || event === "phx_close") {
        // The server dropped the channel; rejoin if we still want it.
        Joined.delete(topic);
        if (Topics.has(topic)) join(topic);
        return;
    }
    if (event !== "data" || !Topics.has(topic)) return;

    const book = bookFromPush(payload);
    if (!book) return;
    Pushed.add(topic);
    Dirty.set(topic, book);
}

function flush(): void {
    for (const [topic, book] of Dirty) {
        const entry = Topics.get(topic);
        if (entry) publisher.publish({ cmcId: entry.cmcId, ...book });
    }
    Dirty.clear();
}

function resetConnectionState(): void {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
    Joined.clear();
    PendingJoins.clear();
    Pushed.clear();
}

function scheduleReconnect(): void {
    if (shuttingDown || reconnectTimer) return;
    logger.info(`socket closed, reconnecting in ${RECONNECT_DELAY_MS}ms`);
    postState(threadId, exchange, WorkerState.Reconnecting);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        connect();
    }, RECONNECT_DELAY_MS);
}

function connect(): void {
    if (shuttingDown) return;

    const ws = new WebSocket(REKU_WS_URL);
    socket = ws;

    ws.on("open", () => {
        if (socket !== ws) return;
        resetConnectionState();
        logger.info("socket open, joining");
        postState(threadId, exchange, WorkerState.Connected);

        heartbeatTimer = setInterval(() => {
            send([null, nextRef(), "phoenix", "heartbeat", {}]);
        }, HEARTBEAT_INTERVAL_MS);

        // Channels do not survive a reconnect: rejoin (and reseed) everything.
        for (const topic of Topics.keys()) join(topic);
    });

    ws.on("message", (raw: RawData) => {
        if (socket !== ws) return;
        try {
            handleMessage(raw);
        } catch {
            // A bad frame must not crash the worker.
        }
    });

    ws.on("close", (code, reason) => {
        if (socket !== ws) return;
        resetConnectionState();
        logger.info(`socket closed code=${code} reason=${reason.toString()}`);
        postState(threadId, exchange, WorkerState.Closed);
        scheduleReconnect();
    });

    ws.on("error", (error) => {
        if (socket !== ws) return;
        logger.error(`socket error: ${errorMessage(error)}`);
        postError(errorMessage(error));
        ws.close();
    });
}

const flushTimer = setInterval(flush, SEND_INTERVAL_MS);

onCommand(async (command) => {
    if (command.type === "subscribe") await subscribe(command.symbols);
    if (command.type === "unsubscribe") unsubscribe(command.symbols);
    if (command.type === "shutdown") {
        shuttingDown = true;
        clearInterval(flushTimer);
        clearInterval(heartbeatTimer);
        clearTimeout(reconnectTimer);
        socket?.close();
        void publisher.close().finally(() => process.exit(0));
    }
});

connect();
void subscribe(initialSymbols);
