ALTER TABLE "promo_rank_round_wager" DROP CONSTRAINT "promo_rank_round_wager_non_negative";--> statement-breakpoint
ALTER TABLE "promo_rank_period_wager" ADD COLUMN "net_loss" numeric(38, 18) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "promo_rank_period_wager" ADD COLUMN "staked" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "promo_rank_round_wager" ADD COLUMN "ladder_stake" numeric(38, 18) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "promo_rank_round_wager" ADD COLUMN "ladder_win" numeric(38, 18) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "promo_rank_round_wager" ADD COLUMN "net_loss_counted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "promo_rank_tier" ADD COLUMN "daily_net_loss_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "promo_rank_tier" ADD COLUMN "weekly_net_loss_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "promo_rank_tier" ADD COLUMN "monthly_net_loss_percent" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "promo_rank_round_wager" ADD CONSTRAINT "promo_rank_round_wager_non_negative" CHECK ("promo_rank_round_wager"."stake" >= 0 AND "promo_rank_round_wager"."margin" >= 0 AND "promo_rank_round_wager"."ladder_stake" >= 0 AND "promo_rank_round_wager"."ladder_win" >= 0);--> statement-breakpoint
ALTER TABLE "promo_rank_tier" ADD CONSTRAINT "promo_rank_tier_net_loss_percent_bounds" CHECK (("promo_rank_tier"."daily_net_loss_percent" is null OR ("promo_rank_tier"."daily_net_loss_percent" > 0 AND "promo_rank_tier"."daily_net_loss_percent" <= 100))
        AND ("promo_rank_tier"."weekly_net_loss_percent" is null OR ("promo_rank_tier"."weekly_net_loss_percent" > 0 AND "promo_rank_tier"."weekly_net_loss_percent" <= 100))
        AND ("promo_rank_tier"."monthly_net_loss_percent" is null OR ("promo_rank_tier"."monthly_net_loss_percent" > 0 AND "promo_rank_tier"."monthly_net_loss_percent" <= 100)));