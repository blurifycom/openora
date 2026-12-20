import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintMigration } from '../pr/migration-lint.mjs';

const rules = (sql) => lintMigration(sql).map((flag) => flag.rule);

test('index without CONCURRENTLY on an existing table is flagged with its line', () => {
  const flags = lintMigration(
    'ALTER TABLE "game" ADD COLUMN "slug" text;--> statement-breakpoint\nCREATE INDEX "game_slug_idx" ON "game" USING btree ("slug");',
  );
  assert.deepEqual(
    flags.map(({ rule, line }) => ({ rule, line })),
    [{ rule: 'index-not-concurrent', line: 2 }],
  );
});

test('index on a table created earlier in the same file is exempt', () => {
  assert.deepEqual(
    rules(
      'CREATE TABLE "promo_x" ("id" uuid PRIMARY KEY);\nCREATE UNIQUE INDEX "promo_x_idx" ON "promo_x" ("id");\nALTER TABLE "promo_x" ADD CONSTRAINT "fk" FOREIGN KEY ("id") REFERENCES "user"("id");',
    ),
    [],
  );
});

test('CONCURRENTLY is flagged because the runner wraps each file in a transaction', () => {
  assert.deepEqual(rules('CREATE INDEX CONCURRENTLY "a_idx" ON "wallet" ("user_id");'), [
    'concurrently-in-transaction',
  ]);
});

test('unique index and unique constraint on an existing table are flagged', () => {
  assert.deepEqual(rules('CREATE UNIQUE INDEX "u" ON "player" ("email");'), [
    'index-not-concurrent',
    'unique-on-existing',
  ]);
  assert.deepEqual(rules('ALTER TABLE "player" ADD CONSTRAINT "u" UNIQUE ("email");'), [
    'unique-on-existing',
  ]);
  assert.deepEqual(
    rules('ALTER TABLE "player" ADD CONSTRAINT "u" UNIQUE USING INDEX "u_idx";'),
    [],
  );
});

test('NOT NULL column without a default is flagged and one with a constant default is not', () => {
  assert.deepEqual(rules('ALTER TABLE "wallet" ADD COLUMN "kind" text NOT NULL;'), [
    'not-null-no-default',
  ]);
  assert.deepEqual(
    rules('ALTER TABLE "wallet" ADD COLUMN "kind" text DEFAULT \'x\' NOT NULL;'),
    [],
  );
});

test('volatile default and serial columns are flagged', () => {
  assert.deepEqual(
    rules('ALTER TABLE "wallet" ADD COLUMN "ref" uuid DEFAULT gen_random_uuid() NOT NULL;'),
    ['volatile-default'],
  );
  assert.deepEqual(rules('ALTER TABLE "wallet" ADD COLUMN "seq" bigserial;'), ['volatile-default']);
  assert.deepEqual(
    rules('ALTER TABLE "wallet" ADD COLUMN "at" timestamptz DEFAULT now() NOT NULL;'),
    [],
  );
});

test('array default with commas is one action, not a parse failure', () => {
  assert.deepEqual(
    rules('ALTER TABLE "w" ADD COLUMN "flags" text[] DEFAULT ARRAY[\'a\',\'b\']::text[] NOT NULL;'),
    [],
  );
});

test('SET NOT NULL on an existing column is flagged', () => {
  assert.deepEqual(rules('ALTER TABLE "game" ALTER COLUMN "slug" SET NOT NULL;'), ['set-not-null']);
});

test('foreign key or CHECK without NOT VALID is flagged and NOT VALID passes', () => {
  assert.deepEqual(
    rules('ALTER TABLE "bet" ADD CONSTRAINT "fk" FOREIGN KEY ("u") REFERENCES "user"("id");'),
    ['constraint-not-valid'],
  );
  assert.deepEqual(rules('ALTER TABLE "bet" ADD CONSTRAINT "c" CHECK ("amount" >= 0);'), [
    'constraint-not-valid',
  ]);
  assert.deepEqual(
    rules('ALTER TABLE "bet" ADD CONSTRAINT "c" CHECK ("amount" >= 0) NOT VALID;'),
    [],
  );
  assert.deepEqual(rules('ALTER TABLE "bet" ADD COLUMN "u" uuid REFERENCES "user"("id");'), [
    'constraint-not-valid',
  ]);
});

test('column type change is flagged', () => {
  assert.deepEqual(
    rules('ALTER TABLE "wallet" ALTER COLUMN "balance" SET DATA TYPE numeric(38, 18);'),
    ['type-change'],
  );
});

test('column, table and type renames are flagged', () => {
  assert.deepEqual(rules('ALTER TABLE "friendship" RENAME COLUMN "a" TO "b";'), ['rename']);
  assert.deepEqual(rules('ALTER TABLE "friendship" RENAME TO "friend";'), ['rename']);
  assert.deepEqual(rules('ALTER TYPE "public"."kind" RENAME VALUE \'a\' TO \'b\';'), ['rename']);
  assert.deepEqual(rules('ALTER TABLE "friendship" RENAME CONSTRAINT "a" TO "b";'), []);
});

test('drop of a column, table, constraint or type is flagged', () => {
  assert.deepEqual(rules('ALTER TABLE "wallet" DROP COLUMN "legacy";'), ['drop']);
  assert.deepEqual(rules('ALTER TABLE "wallet" DROP CONSTRAINT "legacy_check";'), ['drop']);
  assert.deepEqual(rules('DROP TABLE "gamification" CASCADE;'), ['drop']);
  assert.deepEqual(rules('DROP TYPE "public"."legacy_kind";'), ['drop']);
  assert.deepEqual(rules('ALTER TABLE "wallet" ALTER COLUMN "legacy" DROP DEFAULT;'), []);
});

test('enum value added and used in the same file is flagged at the using statement', () => {
  const flags = lintMigration(
    'ALTER TYPE "public"."grant_status" ADD VALUE \'depleted\';\nUPDATE "promo_grant_x" SET "status" = \'depleted\' WHERE false;',
  );
  assert.deepEqual(
    flags.map(({ rule, line }) => ({ rule, line })),
    [
      { rule: 'backfill', line: 2 },
      { rule: 'enum-value-used', line: 2 },
    ],
  );
  assert.deepEqual(rules('ALTER TYPE "public"."grant_status" ADD VALUE \'depleted\';'), []);
});

test('UPDATE and INSERT SELECT backfills are flagged, INSERT VALUES is not', () => {
  assert.deepEqual(rules('UPDATE "promo_race" SET "x" = 1;'), ['backfill']);
  assert.deepEqual(rules('INSERT INTO "ledger_user_limit" ("a") SELECT "a" FROM "user_limit";'), [
    'backfill',
  ]);
  assert.deepEqual(rules('INSERT INTO "openora_instance" ("id") VALUES (1);'), []);
});

test('idempotent DO block wrapping a constraint is read through', () => {
  assert.deepEqual(
    rules(
      'DO $$ BEGIN\n ALTER TABLE "bet" ADD CONSTRAINT "fk" FOREIGN KEY ("u") REFERENCES "user"("id");\nEXCEPTION WHEN duplicate_object THEN null;\nEND $$;',
    ),
    ['constraint-not-valid'],
  );
});

test('procedural DO block, unknown statement and unterminated quote are unparseable', () => {
  assert.deepEqual(rules('DO $$ DECLARE n int; BEGIN IF true THEN RETURN; END IF; END $$;'), [
    'unparseable',
  ]);
  assert.deepEqual(rules('VACUUM FULL "wallet";'), ['unparseable']);
  const flags = lintMigration('CREATE TABLE "a" ("id" int);\nUPDATE "b" SET "c" = \'open;');
  assert.equal(flags.at(-1).rule, 'unparseable');
  assert.equal(flags.at(-1).line, 2);
});

test('comments, breakpoints and safe statements raise nothing', () => {
  assert.deepEqual(
    rules(
      '-- a note; with a semicolon\nCREATE TYPE "public"."k" AS ENUM(\'a\');--> statement-breakpoint\n/* block; */\nCREATE OR REPLACE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN DELETE FROM x; RETURN NEW; END; $fn$;\nCOMMENT ON TABLE "wallet" IS \'x\';',
    ),
    [],
  );
});

test('dropping an index, trigger, function or policy is flagged', () => {
  assert.deepEqual(rules('DROP INDEX "wallet_user_idx";'), ['drop-guard']);
  assert.deepEqual(rules('DROP INDEX IF EXISTS public."wallet_user_idx" CASCADE;'), ['drop-guard']);
  assert.deepEqual(rules('DROP TRIGGER "audit_immutable" ON "audit_log";'), ['drop-guard']);
  assert.deepEqual(rules('DROP FUNCTION "audit_block_update"();'), ['drop-guard']);
  assert.deepEqual(rules('DROP POLICY "owner_only" ON "wallet";'), ['drop-guard']);
});

test('an index created earlier in the same migration may be dropped', () => {
  assert.deepEqual(
    rules(
      'CREATE TABLE "x" ("id" uuid);\nCREATE INDEX "x_idx" ON "x" ("id");\nDROP INDEX "x_idx";',
    ),
    [],
  );
});

test('disabling a trigger and locking a table are flagged, enabling a trigger is not', () => {
  assert.deepEqual(rules('ALTER TABLE "audit_log" DISABLE TRIGGER ALL;'), ['disable-trigger']);
  assert.deepEqual(rules('ALTER TABLE "audit_log" ENABLE TRIGGER ALL;'), []);
  assert.deepEqual(rules('LOCK TABLE "wallet" IN ACCESS EXCLUSIVE MODE;'), ['lock-table']);
  assert.deepEqual(rules('LOCK "wallet";'), ['lock-table']);
});
