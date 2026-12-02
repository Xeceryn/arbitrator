-- Rows that were already disabled before the *DisabledAt columns existed have
-- no recorded transition: the last update is the best available estimate.
UPDATE "market" SET "tradeDisabledAt" = "updatedAt" WHERE NOT "tradeEnabled" AND "tradeDisabledAt" IS NULL;--> statement-breakpoint
UPDATE "chain_link" SET "depositDisabledAt" = "updatedAt" WHERE NOT "depositEnabled" AND "depositDisabledAt" IS NULL;--> statement-breakpoint
UPDATE "chain_link" SET "withdrawDisabledAt" = "updatedAt" WHERE NOT "withdrawEnabled" AND "withdrawDisabledAt" IS NULL;
