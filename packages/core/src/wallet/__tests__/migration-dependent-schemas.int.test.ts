import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { Pool } from 'pg';
import { migrate as migrateServer, runMigrations } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate } from '../migrate.js';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle/migrations', import.meta.url));
const LAST_MIGRATION_BEFORE_TYPE_REBUILD = '0050_violet_roulette';
const TYPE_REBUILD_MIGRATION = '0051_wallet_transaction_type_drop_tip';
const TYPE_REBUILD_FIRST_RELEASE_SQL = [
  'ALTER TABLE "wallet_transaction" ALTER COLUMN "type" SET DATA TYPE text;--> statement-breakpoint',
  'DROP TYPE "public"."wallet_transaction_type";--> statement-breakpoint',
  `CREATE TYPE "public"."wallet_transaction_type" AS ENUM('deposit', 'withdrawal', 'bet', 'win', 'loss', 'bonus', 'gift', 'rain', 'manual_credit', 'manual_debit', 'swap_out', 'swap_in', 'bet_reversal', 'cashback', 'win_reversal', 'donation', 'referral_reward');--> statement-breakpoint`,
  'ALTER TABLE "wallet_transaction" ALTER COLUMN "type" SET DATA TYPE "public"."wallet_transaction_type" USING "type"::"public"."wallet_transaction_type";',
].join('\n');

type Journal = { entries: { tag: string }[] };

let db: TestDb | undefined;
let pool: Pool | undefined;
let olderMigrationsFolder: string | undefined;

async function copyMigrations(lastTag?: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'wallet-migrations-'));
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as Journal;
  const lastIndex = lastTag
    ? journal.entries.findIndex(({ tag }) => tag === lastTag)
    : journal.entries.length - 1;
  await writeFile(
    journalPath,
    JSON.stringify({ ...journal, entries: journal.entries.slice(0, lastIndex + 1) }),
  );
  return folder;
}

async function createDbMigratedWith(folder: string): Promise<{ db: TestDb; pool: Pool }> {
  olderMigrationsFolder = folder;
  db = await createTestDb([
    migrateServer,
    (databaseUrl) =>
      runMigrations({
        migrationsFolder: folder,
        migrationsTable: '__drizzle_migrations_wallet',
        migrationsSchema: 'drizzle',
        databaseUrl,
      }),
  ]);
  pool = new Pool({ connectionString: db.url, max: 1 });
  return { db, pool };
}

async function createSandboxLedger(pool: Pool, type: string): Promise<string> {
  const schema = `sb_${randomUUID().replaceAll('-', '')}`;
  await pool.query(`CREATE SCHEMA "${schema}"`);
  await pool.query(
    `CREATE TABLE "${schema}".wallet_transaction (LIKE public.wallet_transaction INCLUDING DEFAULTS)`,
  );
  await pool.query(
    `INSERT INTO "${schema}".wallet_transaction (id, wallet_id, type, amount, currency, status, created_at)
     SELECT gen_random_uuid(), gen_random_uuid(), $1, 5, 'USD', 'completed', now()`,
    [type],
  );
  return schema;
}

async function transactionTypeLabels(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ label: string }>(
    `SELECT unnest(enum_range(NULL::public.wallet_transaction_type))::text AS label`,
  );
  return rows.map(({ label }) => label);
}

afterEach(async () => {
  await pool?.end();
  await db?.drop();
  if (olderMigrationsFolder) {
    await rm(olderMigrationsFolder, { recursive: true, force: true });
  }
  pool = undefined;
  db = undefined;
  olderMigrationsFolder = undefined;
});

it('rebuilds the transaction type while another schema holds ledger rows on it', async () => {
  const { db, pool } = await createDbMigratedWith(
    await copyMigrations(LAST_MIGRATION_BEFORE_TYPE_REBUILD),
  );
  const schema = await createSandboxLedger(pool, 'bet');

  await migrate(db.url);

  const { rows } = await pool.query<{ type: string; column_type: string }>(
    `SELECT type::text AS type, pg_typeof(type)::text AS column_type FROM "${schema}".wallet_transaction`,
  );
  expect(rows).toEqual([{ type: 'bet', column_type: 'wallet_transaction_type' }]);
  const labels = await transactionTypeLabels(pool);
  expect(labels).toContain('hold_refund');
  expect(labels).not.toContain('tip');
});

it('does not rerun the type rebuild on a database that applied its first release', async () => {
  const folder = await copyMigrations();
  await writeFile(join(folder, `${TYPE_REBUILD_MIGRATION}.sql`), TYPE_REBUILD_FIRST_RELEASE_SQL);
  const { db, pool } = await createDbMigratedWith(folder);

  await migrate(db.url);

  expect(await transactionTypeLabels(pool)).toContain('hold_refund');
  const { rows } = await pool.query<{ applied: number }>(
    `SELECT count(*)::int AS applied FROM drizzle.__drizzle_migrations_wallet`,
  );
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  expect(rows).toEqual([{ applied: journal.entries.length }]);
});

it('refuses the upgrade while another schema holds tip ledger rows', async () => {
  const { db, pool } = await createDbMigratedWith(
    await copyMigrations(LAST_MIGRATION_BEFORE_TYPE_REBUILD),
  );
  const schema = await createSandboxLedger(pool, 'tip');

  await expect(migrate(db.url)).rejects.toThrow(/1 wallet_transaction row\(s\) have type 'tip'/);

  const { rows } = await pool.query<{ type: string }>(
    `SELECT type::text AS type FROM "${schema}".wallet_transaction`,
  );
  expect(rows).toEqual([{ type: 'tip' }]);
  expect(await transactionTypeLabels(pool)).toContain('tip');
});
