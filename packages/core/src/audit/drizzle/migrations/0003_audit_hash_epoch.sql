CREATE TABLE "audit_hash_epoch" (
	"version" integer PRIMARY KEY NOT NULL,
	"from_seq" bigint NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_hash_epoch_from_seq_key" UNIQUE("from_seq"),
	CONSTRAINT "audit_hash_epoch_version_positive" CHECK ("audit_hash_epoch"."version" > 0),
	CONSTRAINT "audit_hash_epoch_from_seq_positive" CHECK ("audit_hash_epoch"."from_seq" > 0)
);
