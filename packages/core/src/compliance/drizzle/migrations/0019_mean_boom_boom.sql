ALTER TABLE "rg_limit_version" ADD COLUMN "session_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rg_limit_version" ADD COLUMN "session_ends_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "rg_limit_version_signed_in_user_id_idx" ON "rg_limit_version" USING btree ("user_id") WHERE "rg_limit_version"."session_started_at" is not null;