/**
 * The four directed base-currency routes the signal board can stream.
 *
 * A leg belongs to exactly one route: the buy exchange has one base currency
 * and so does the sell exchange. Keep the order in sync with the UI's
 * `SIGNAL_ROUTES` (A–D); the order is used for canonical URLs and tests.
 */
export const OPPORTUNITY_ROUTES = {
    "idr-usdt": { buy: "idr", sell: "usdt" },
    "usdt-idr": { buy: "usdt", sell: "idr" },
    "usdt-usdt": { buy: "usdt", sell: "usdt" },
    "idr-idr": { buy: "idr", sell: "idr" },
} as const;

export const OPPORTUNITY_ROUTE_KEYS = [
    "idr-usdt",
    "usdt-idr",
    "usdt-usdt",
    "idr-idr",
] as const;

/**
 * The route key, distinct from the existing `OpportunityRoute` leg type in
 * `opportunity.ts` (which describes a directed cmc/buy/sell triple).
 */
export type OpportunityRouteKey = (typeof OPPORTUNITY_ROUTE_KEYS)[number];
