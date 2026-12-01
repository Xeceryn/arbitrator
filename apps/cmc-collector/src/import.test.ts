import { describe, expect, test } from "bun:test";

import { type DesiredMarket, type ExistingMarket, diffMarkets } from "./import";

const existing = (
    overrides: Partial<ExistingMarket> & {
        id: number;
        cryptocurrencyId: number;
    },
): ExistingMarket => ({
    exchangeId: 1,
    exchangeSymbol: "BTC",
    tradeEnabled: true,
    ...overrides,
});

const desired = (
    overrides: Partial<DesiredMarket> & { cryptocurrencyId: number },
): DesiredMarket => ({
    exchangeId: 1,
    exchangeSymbol: "BTC",
    tradeEnabled: true,
    ...overrides,
});

describe("diffMarkets", () => {
    test("creates only listings lister does not have", () => {
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1 })],
            [
                desired({ cryptocurrencyId: 1 }),
                desired({ cryptocurrencyId: 2, exchangeSymbol: "ETH" }),
            ],
        );

        expect(diff.create).toEqual([
            desired({ cryptocurrencyId: 2, exchangeSymbol: "ETH" }),
        ]);
        expect(diff.matched.map((entry) => entry.existing.id)).toEqual([10]);
        expect(diff.delist).toEqual([]);
    });

    test("an unchanged existing listing produces no change", () => {
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1 })],
            [desired({ cryptocurrencyId: 1 })],
        );

        expect(diff.matched).toHaveLength(1);
        expect(diff.matched[0]?.tradeEnabled).toBeUndefined();
        expect(diff.matched[0]?.symbolDrift).toBeUndefined();
    });

    test("a suspended or resumed listing only syncs tradeEnabled", () => {
        const diff = diffMarkets(
            [
                existing({ id: 10, cryptocurrencyId: 1, tradeEnabled: true }),
                existing({ id: 11, cryptocurrencyId: 2, tradeEnabled: false }),
            ],
            [
                desired({ cryptocurrencyId: 1, tradeEnabled: false }),
                desired({ cryptocurrencyId: 2, tradeEnabled: true }),
            ],
        );

        expect(diff.create).toEqual([]);
        expect(diff.delist).toEqual([]);
        expect(
            diff.matched.map((entry) => [
                entry.existing.id,
                entry.tradeEnabled,
            ]),
        ).toEqual([
            [10, false],
            [11, true],
        ]);
    });

    test("a ticker rename is reported, not applied", () => {
        const diff = diffMarkets(
            [
                existing({
                    id: 10,
                    cryptocurrencyId: 1,
                    exchangeSymbol: "MATIC",
                }),
            ],
            [desired({ cryptocurrencyId: 1, exchangeSymbol: "POL" })],
        );

        expect(diff.matched[0]?.symbolDrift).toBe("POL");
        expect(diff.matched[0]?.tradeEnabled).toBeUndefined();
    });

    test("delists listings the exchange no longer has", () => {
        const gone = existing({
            id: 11,
            cryptocurrencyId: 2,
            tradeEnabled: false,
        });
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1 }), gone],
            [desired({ cryptocurrencyId: 1 })],
        );

        expect(diff.delist).toEqual([gone]);
    });

    test("a disabled listing still on the exchange is not delisted", () => {
        const diff = diffMarkets(
            [existing({ id: 10, cryptocurrencyId: 1, tradeEnabled: false })],
            [desired({ cryptocurrencyId: 1, tradeEnabled: false })],
        );

        expect(diff.delist).toEqual([]);
        expect(diff.create).toEqual([]);
    });

    test("keys by exchange and coin, and ignores duplicate snapshot rows", () => {
        const diff = diffMarkets(
            [existing({ id: 10, exchangeId: 1, cryptocurrencyId: 1 })],
            [
                desired({ exchangeId: 2, cryptocurrencyId: 1 }),
                desired({ exchangeId: 2, cryptocurrencyId: 1 }),
            ],
        );

        expect(diff.create).toEqual([
            desired({ exchangeId: 2, cryptocurrencyId: 1 }),
        ]);
        expect(diff.delist.map((row) => row.id)).toEqual([10]);
    });
});
