CREATE TYPE "public"."wallet_address_format" AS ENUM('evm', 'tron', 'solana', 'xrp', 'bitcoin', 'bitcoin_cash', 'litecoin', 'dogecoin');--> statement-breakpoint
ALTER TABLE "wallet_asset" ADD COLUMN "decimals" integer;--> statement-breakpoint
ALTER TABLE "wallet_asset" ADD COLUMN "network_label" text;--> statement-breakpoint
ALTER TABLE "wallet_asset" ADD COLUMN "address_format" "wallet_address_format";--> statement-breakpoint
ALTER TABLE "wallet_asset" ADD COLUMN "native_currency" text;--> statement-breakpoint
ALTER TABLE "wallet_asset" ADD COLUMN "native_provider_asset_id" text;--> statement-breakpoint
ALTER TABLE "wallet_asset" ADD COLUMN "contract_address" text;--> statement-breakpoint
ALTER TABLE "wallet_asset" ADD CONSTRAINT "wallet_asset_decimals_check" CHECK ("wallet_asset"."decimals" BETWEEN 0 AND 255);