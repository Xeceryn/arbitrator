# apps/sender

Exchange worker orchestrator. Elysia v2 + Eden on `:3002` (OpenAPI at
`/openapi`); owns a `node:worker_threads` pool and the desired-state reconciler.

## Run

```bash
bun run dev            # bun run --watch src/index.ts
bun run build
# Focused typecheck that EXCLUDES legacy workers:
bunx tsc -p apps/sender/tsconfig.app.json --noEmit
bun test apps/sender/src   # orchestrator + local book + exchange adapters
```

There is no `typecheck` script; use the focused `tsc` above (run from repo root).

## Structure

```
src/app.ts        createApp() builds the Elysia app; exports `app` + `App` type
src/index.ts      exports the app, app.listen(3002) unless inAotBuild()
src/orchestrator/ service.ts (state + debounce), reconcile.ts (PURE, tested),
                  registry.ts (worker adapters), pool.ts (threads, tested),
                  bootstrap.ts (wiring), lister.ts (ListerGateway over the
                  injected treaty client; the client itself lives in plugins/lister.ts)
src/plugins/      lister.ts (decorate `lister` = @arbitrator/sdk treaty),
                  orchestrator.ts (decorate + first reconcile onStart),
                  events.ts (consume metadata.changed -> notifyMetadataChanged,
                  onStop closes the consumer)
src/workers/      protocol.ts (worker control), orderbooks/*.ts (one per exchange),
                  book-stream.ts + local-orderbook.ts (shared snapshot+delta
                  runtime), adapters/*.ts (okx/bitget/bybit frame parsing, tested)
src/types, src/utils, src/vendor   legacy shims (delete once all workers migrate)
```

Route `params`/`body`/`response` schemas are TypeBox (`typebox@1`) imported from
`@arbitrator/contracts` (or `{ Type as t }` from `typebox` locally). No zod, so
`openapi()` needs no `mapJsonSchema`. Contract schemas are validated with
`Value.Check` / `Value.Parse` from `typebox/value`.

`src/index.ts` exports `app` (named + default) and only listens when
`inAotBuild()` is false, so an AOT build can evaluate the route graph without a
socket, a reconcile or a RabbitMQ consumer. Note: `.use(websocket())` currently
makes the bun AOT plugin fail (`Bundle failed`), so `bun build.ts` does not
complete until that is resolved upstream — plain `bun build --target=bun` works.

## Routes

`POST /exchanges/:slug/start` (501 if no adapter), `POST /exchanges/:slug/stop`,
`POST /reconcile` (force full reconcile), `GET /exchanges`, `GET /workers`,
`WS /exchanges/ws` (server-push status; the UI fans this out, nothing polls).

Elysia v2 rules: route options come **before** the handler, and `.ws()` needs
`.use(websocket())` from `elysia/websocket`. Every route carries `detail`
tags (`orchestrator`, `workers`, `events`); the WS route is hidden from OpenAPI.

Lister calls go through `orchestrator/lister.ts` (`@arbitrator/sdk` Eden client).
Eden **rejects** instead of returning an error tuple, so fire-and-forget
reconciles (`schedule()`, `onStart`) always `.catch()` — a lister outage logs and
keeps the server up.

## Non-obvious rules

- **`orchestrator/reconcile.ts` stays pure** (no I/O, time, or randomness). All
  lister/worker I/O sits at the edges in `service.ts`/`pool.ts`. Keep the tests
  passing.
- Reconcile is level-triggered/single-flight with a 300 ms debounce: recompute
  full desired state, apply only the delta. Never apply an event's diff directly
  (ADR 0001).
- **Control vs data plane (ADR 0002):** `postMessage` carries control only
  (`workerCommandSchema`/`workerEventSchema`); orderbook data goes to RabbitMQ
  directly from each worker (`sendToQueueNow` to `Queues.orderbookFor(exchange)`).
  Do not route orderbook data through the parent. `createOrderbookPublisher`
  asserts that queue first, so an exchange added while the receiver is running
  still has a queue to publish into (the receiver only declares queues at boot).
- Migrated workers use the contracts protocol (`bootstrap` / `onCommand` /
  `createOrderbookPublisher`): `binance`, `bitget`, `bybit`, `gate-io`,
  `indodax`, `kucoin`, `mexc`, `mobee`, `okx`, `pintu`, `reku`. Legacy workers still read
  `Bun.argv` and `self.postMessage` and use the `src/types` / `src/utils`
  shims: `bitmart`, `huobi`.
- `okx`, `bitget` and `bybit` stream a snapshot followed by incremental
  updates, so their worker entries are one line: `runBookStream(<adapter>)`
  (`workers/book-stream.ts`). The runtime keeps one `LocalOrderbook` per symbol,
  publishes nothing before a snapshot, and resyncs a book (batched unsubscribe +
  subscribe: the only way these exchanges re-send a snapshot) on a sequence
  break or a book that a merge crossed. Integrity is the sequence chain only:
  OKX `prevSeqId` == last `seqId` (its `checksum` is deprecated and always 0),
  Bitget `pseq` == last `seq` (no checksum on v2 spot `books`), Bybit `u` ==
  last `u` + 1 on `orderbook.50`. A book whose _snapshot_ is already crossed
  (OKX pre-open) is not published and not resynced.
  A watchdog re-requests symbols with no snapshot after 15 s and gives up after
  3 attempts (reported via `postError`); reconnect resets every book and
  replays all subscriptions. Reconcile `unsubscribe` frees the book immediately.
  Bybit fails a whole subscribe batch for one bad topic, so its adapter maps
  `req_id` -> topics and retries the rest (`ctx.retry`); OKX and Bitget reject
  only the bad arg. OKX's URL is port 443 (8443 is being retired).
  Adapters own only parsing + sequence rules; test them in
  `adapters/adapters.test.ts` with the fake context (frames there are trimmed
  live captures).
- These exchange hosts (and binance/mexc) are DNS-blocked by Indonesian ISP
  resolvers (they answer with a block-page IP, which surfaces as TLS
  `certificate has expired` / `ECONNREFUSED`). The host must use a resolver
  such as 1.1.1.1; containers inherit it from the host.
- Indodax displays `traded_currency_unit` (what lister stores as
  `market.exchangeSymbol`) but subscribes with its pair `id` (or with
  `old_ticker_id` for renamed markets — AAVE trades as `lendidr`). The worker
  maps CMC id -> pair id through `workers/orderbooks/indodax-symbols.ts`
  (generated from `indodax.com/api/pairs`), falling back to `<ticker>idr`.
  Regenerate it with `bun run indodax:symbols` in `apps/cmc-collector`; do not
  hand-edit the table.
- Pintu subscribes to `aggrbook.snapshot.50.<ticker>-IDR` and is IDR-quoted:
  the worker multiplies the reported base volume by price so the published
  level is `[price, idr_notional]`, which is what the receiver expects for
  `baseCurrency: "idr"`. The server sends `heartbeat-request`; the worker echoes
  its `request_id` with `heartbeat-response`.
- Reku's lister slug is its CMC slug, `rekeningku-com` (worker file
  `orderbooks/reku.ts`, wire helpers + tests in `workers/reku.ts`). Market
  data is public: `wss://stream.reku.id/socket/websocket?vsn=2.0.0` is a
  Phoenix channel socket (`[joinRef, ref, topic, event, payload]`, heartbeat on
  topic `phoenix` every 30 s). `order:<rekuCoinId>` pushes the full 40-level
  book (`{ bs: { b, s } }`) only when it changes, never on join, so each joined
  coin is seeded from `GET api.reku.id/v2/orderbook?symbol=<CD>_IDR`. Topics use
  Reku's internal coin id, resolved from `GET api.reku.id/v2/price` (`cd` ->
  `id`); an unknown topic is still acked `ok`, so unknown tickers are rejected
  before joining. Levels are `[idr_notional, price, base_volume]`; the worker
  publishes `[price, idr_notional]`. Books are flushed at most once a second
  per coin, keeping the latest (a quiet book must not lose its last change).
- Mobee (`mobee`, created by cmc-collector's `--mobee` scan) streams from
  `wss://service-v2.mobee.com/ws`: public, **protobuf** binary frames with no
  published `.proto`. `workers/mobee.ts` holds a minimal codec plus the field
  numbers read off live frames (documented at the top of that file; tests use
  real captures). Topic `order_book.<exchangeSymbol>_IDR.current` pushes the
  full top-50 book on subscribe and every ~2 s; levels are base quantity, so
  the worker publishes `[price, price * qty]`. An unknown pair is rejected in
  the `ack` (`Not supported`), reported per cmcId. The server closes with
  1009 on a frame over ~1 KB, so subscribes are split into <=900-byte frames;
  one socket held all ~240 IDR books in a live test. No app heartbeat.
- To typecheck a worker, add its file to `tsconfig.app.json` `include`. That list
  currently names `binance`, `bitget`, `bybit`, `gate-io`, `indodax`, `kucoin`,
  `mobee`, `okx`, `pintu`, `reku` plus the book-stream runtime — `mexc` is migrated but not
  included yet, so it is not covered by the focused `tsc`.
- A new worker entry must also be added to `build.ts` (`entrypoints`), or the
  runtime image has no file to spawn.
- A worker that dies is respawned by the pool, not by a reconcile; worker socket
  retry is the worker's own concern.
- Started exchanges need lister reachable (`LISTER_URL`, default
  `http://localhost:3001`).
