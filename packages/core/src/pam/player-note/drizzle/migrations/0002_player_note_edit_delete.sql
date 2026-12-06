ALTER TABLE "player_note" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "player_note" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "player_note" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
CREATE INDEX "player_note_player_id_created_at_idx" ON "player_note" USING btree ("player_id","created_at") WHERE "player_note"."deleted_at" IS NULL;