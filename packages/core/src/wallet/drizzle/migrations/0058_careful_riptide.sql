CREATE TABLE "ledger_session_limit" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"limit_id" uuid NOT NULL,
	"minutes" integer NOT NULL,
	"started_at" timestamp with time zone,
	"ends_at" timestamp with time zone
);
