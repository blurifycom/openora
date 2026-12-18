LOCK TABLE "rg_flag" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
UPDATE "rg_flag" AS f
SET status = 'cleared', cleared_at = now()
FROM (
  SELECT id, row_number() OVER (
    PARTITION BY user_id, flag_type, coalesce(limit_type, '')
    ORDER BY flagged_at ASC, id ASC
  ) AS age_rank
  FROM "rg_flag"
  WHERE status = 'active'
) AS ranked
WHERE f.id = ranked.id AND ranked.age_rank > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "rg_flag_active_user_id_flag_type_limit_type_key" ON "rg_flag" USING btree ("user_id","flag_type",coalesce("limit_type", '')) WHERE "rg_flag"."status" = 'active';
