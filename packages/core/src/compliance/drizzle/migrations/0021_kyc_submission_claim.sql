CREATE TABLE "kyc_submission_claim" (
	"user_id" uuid NOT NULL,
	"tier" text NOT NULL,
	"token" uuid NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "kyc_submission_claim_user_id_tier_pk" PRIMARY KEY("user_id","tier")
);
