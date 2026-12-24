CREATE TABLE "kyc_unapplied_decision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference_id" text NOT NULL,
	"tier" text,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kyc_unapplied_decision_reference_id_tier_key" UNIQUE NULLS NOT DISTINCT("reference_id","tier")
);
--> statement-breakpoint
CREATE INDEX "kyc_unapplied_decision_received_at_idx" ON "kyc_unapplied_decision" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "kyc_verification_reference_id_idx" ON "kyc_verification" USING btree ("reference_id");