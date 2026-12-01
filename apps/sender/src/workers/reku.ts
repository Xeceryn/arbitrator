/**
 * Reku (lister slug `rekeningku-com`) wire format. Pure helpers only, so they
 * can be tested without spawning the worker (`orderbooks/reku.ts`).
 *
 * Market data is public:
 * - `GET https://api.reku.id/v2/price` lists every coin as `{ id, cd, ... }`;
 *   `id` is Reku's internal coin id used in websocket topics, `cd` the ticker.
 * - `GET https://api.reku.id/v2/orderbook?symbol=<CD>_IDR` returns the top 40
 *   levels per side as `{ b, s }` (`{ b: null, s: null }` for unknown symbols).
 * - `wss://stream.reku.id/socket/websocket?vsn=2.0.0` is a Phoenix channel
 *   socket. Joining `order:<id>` pushes a full book (`{ bs: { b, s } }`, same
 *   level shape as REST) every time it changes — never on join, hence the REST
 *   seed. Joining an unknown topic is still acked `ok`.
 *
 * A level is `[idr_notional, price, base_volume]`, e.g.
 * `[7086000, "1123470000", 0.0063072445]`.
 */

export const REKU_API_URL = "https://api.reku.id";
export const REKU_WS_URL = "wss://stream.reku.id/socket/websocket?vsn=2.0.0";
export const REKU_QUOTE = "IDR";

export type RekuLevelRaw = [
    idrNotional: number | string,
    price: number | string,
    baseVolume?: number | string,
];

export type RekuBookRaw = {
    b?: RekuLevelRaw[] | null;
    s?: RekuLevelRaw[] | null;
};

export type RekuCoinRaw = { id: number; cd: string };

export type Level = [price: number, idrNotional: number];

export type Book = { asks: Level[]; bids: Level[] };

/** Phoenix v2 serializer frame: `[joinRef, ref, topic, event, payload]`. */
export type PhoenixFrame = [
    joinRef: string | null,
    ref: string | null,
    topic: string,
    event: string,
    payload: unknown,
];

export const orderTopic = (coinId: number): string => `order:${coinId}`;

export const restSymbol = (ticker: string): string =>
    `${ticker.toUpperCase()}_${REKU_QUOTE}`;

/**
 * lister marks Reku as IDR-quoted, so the receiver expects `[price,
 * idr_notional]`. Reku already reports the IDR notional first, so it is reused
 * as-is instead of recomputed from price * volume.
 */
export function toLevel(row: RekuLevelRaw): Level | undefined {
    const price = Number(row[1]);
    const notional = Number(row[0]);
    if (!Number.isFinite(price) || !Number.isFinite(notional)) return undefined;
    if (price <= 0 || notional <= 0) return undefined;
    return [price, notional];
}

function toLevels(rows: RekuLevelRaw[] | null | undefined): Level[] {
    if (!Array.isArray(rows)) return [];
    const levels: Level[] = [];
    for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const level = toLevel(row);
        if (level) levels.push(level);
    }
    return levels;
}

/** Normalize a REST body or a websocket `bs` payload. `s` = asks, `b` = bids. */
export function parseBook(raw: unknown): Book | undefined {
    if (typeof raw !== "object" || raw === null) return undefined;
    const book = raw as RekuBookRaw;
    if (!Array.isArray(book.b) && !Array.isArray(book.s)) return undefined;
    return { asks: toLevels(book.s), bids: toLevels(book.b) };
}

/** Ticker (upper case) -> Reku coin id, from `/v2/price`. */
export function parseCoinIds(raw: unknown): Map<string, number> {
    const ids = new Map<string, number>();
    if (!Array.isArray(raw)) return ids;
    for (const coin of raw as Partial<RekuCoinRaw>[]) {
        if (typeof coin?.id !== "number" || typeof coin.cd !== "string")
            continue;
        ids.set(coin.cd.toUpperCase(), coin.id);
    }
    return ids;
}

export function parseFrame(raw: string): PhoenixFrame | undefined {
    let frame: unknown;
    try {
        frame = JSON.parse(raw);
    } catch {
        return undefined;
    }
    if (!Array.isArray(frame) || frame.length !== 5) return undefined;
    if (typeof frame[2] !== "string" || typeof frame[3] !== "string") {
        return undefined;
    }
    return frame as PhoenixFrame;
}

/** The book inside an `order:<id>` `data` push. */
export function bookFromPush(payload: unknown): Book | undefined {
    if (typeof payload !== "object" || payload === null) return undefined;
    return parseBook((payload as { bs?: unknown }).bs);
}
