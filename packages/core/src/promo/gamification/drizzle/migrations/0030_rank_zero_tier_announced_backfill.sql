UPDATE "promo_player_rank"
SET "announced_tier_id" = "promo_player_rank"."tier_id"
FROM "promo_rank_tier"
WHERE "promo_rank_tier"."id" = "promo_player_rank"."tier_id"
  AND "promo_rank_tier"."wager_threshold" = 0
  AND "promo_player_rank"."announced_tier_id" IS NULL;
