DROP INDEX "chat_msg_deleted_at_idx";--> statement-breakpoint
CREATE INDEX "chat_msg_global_created_at_idx" ON "chat_message" USING btree ("created_at") WHERE "chat_message"."room_id" is null;