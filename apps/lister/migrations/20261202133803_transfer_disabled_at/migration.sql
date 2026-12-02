ALTER TABLE "chain_link" ADD COLUMN "withdrawDisabledAt" timestamp;--> statement-breakpoint
ALTER TABLE "chain_link" ADD COLUMN "depositDisabledAt" timestamp;--> statement-breakpoint
ALTER TABLE "market" ADD COLUMN "tradeDisabledAt" timestamp;