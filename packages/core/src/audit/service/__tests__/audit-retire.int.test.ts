import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate as migrateAudit, withDatabase } from '../../migrate.js';
import {
  appendAuditEntries,
  enqueueAuditInTransaction,
  type RecordInput,
} from '../audit.service.js';
import { CHAIN_MOVED_TRIGGER, HASH_VERSION } from '../../schema/index.js';
import { UNSEAL_HASH_EPOCHS_SQL } from './hash-epochs.fixture.js';
import { drainAuditOutbox } from '../audit-shipper.service.js';
import { main as auditCopy, type CopyHooks } from '../audit-copy.service.js';

type Env = Record<string, string>;

const entry = (action: string): RecordInput => ({
  actorType: 'system',
  action,
  resourceType: 'rate',
  after: { at: '2026-03-01T10:20:30.000Z' },
});

let db: TestDb;
let env: Env;
let pools: Pool[];
let roles: string[];
let auditDatabase: string;
let stdout: string[];

const adminOf = (url: string) => withDatabase(url, 'postgres');

function pool(url: string): Pool {
  const created = new Pool({ connectionString: url, max: 2 });
  created.on('error', () => undefined);
  pools.push(created);
  return created;
}

const loginUrl = (role: string, database: string) => {
  const url = new URL(withDatabase(db.url, database));
  url.username = role;
  url.password = randomBytes(12).toString('hex');
  return url.toString();
};

const auditAdmin = () => pool(withDatabase(db.url, auditDatabase));

async function tableExists(target: Pool, name: string): Promise<boolean> {
  const { rows } = await target.query<{ present: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS present',
    [name],
  );
  return rows[0]?.present ?? false;
}

async function rowCount(target: Pool, table: string): Promise<number> {
  const { rows } = await target.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
  return Number(rows[0]?.n);
}

const run = (...argv: string[]) => auditCopy(argv, env);

async function refusal(argv: string[], hooks: CopyHooks = {}): Promise<string> {
  const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    expect(await auditCopy(argv, env, hooks)).toBe(1);
    return errors.mock.calls.map(([line]) => String(line)).join('');
  } finally {
    errors.mockRestore();
  }
}

const printed = () => stdout.join('');

const UNMARK_SPLIT = 'COMMENT ON FUNCTION audit_outbox_deny_unshipped_delete() IS NULL';
const UNFENCE = 'ALTER TABLE audit_log DISABLE TRIGGER audit_log_moved';

const unsealMain = () => pool(db.url).query(UNSEAL_HASH_EPOCHS_SQL);

const ship = () =>
  drainAuditOutbox(
    drizzle(pool(env['AUDIT_SHIPPER_DATABASE_URL'] ?? ''), { casing: 'snake_case' }),
    drizzle(pool(env['AUDIT_DATABASE_URL'] ?? ''), { casing: 'snake_case' }),
  );

const enqueue = (action: string) =>
  db.drizzle.db.transaction((tx) => enqueueAuditInTransaction(tx, entry(action)));

beforeEach(async () => {
  stdout = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
    stdout.push(String(line));
    return true;
  });
  pools = [];
  db = await createTestDb([migrateServer, migrateAudit]);
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  roles = [`audit_w_${suffix}`, `audit_s_${suffix}`];
  auditDatabase = `${databaseName(db.url)}_a`;
  const mainDatabase = databaseName(db.url);
  env = {
    DATABASE_ADMIN_URL: db.url,
    AUDIT_DATABASE_URL: loginUrl(roles[0] ?? '', auditDatabase),
    AUDIT_SHIPPER_DATABASE_URL: loginUrl(roles[1] ?? '', mainDatabase),
  };
  await db.drizzle.db.transaction((tx) =>
    appendAuditEntries(
      tx,
      ['one', 'two', 'three'].map((action) => ({
        eventId: randomUUID(),
        entry: {
          ...entry(`rate.${action}`),
          correlationId: null,
          createdAt: new Date().toISOString(),
        },
      })),
    ),
  );
  await migrateAudit({
    adminUrl: db.url,
    auditUrl: env['AUDIT_DATABASE_URL'],
    shipperUrl: env['AUDIT_SHIPPER_DATABASE_URL'],
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const created of pools) {
    await created.end().catch(() => undefined);
  }
  await db.drop();
  const admin = new Pool({ connectionString: adminOf(db.url) });
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${auditDatabase}" WITH (FORCE)`);
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName(db.url)}" WITH (FORCE)`);
    for (const role of roles) {
      await admin.query(`DROP ROLE IF EXISTS "${role}"`);
    }
  } finally {
    await admin.end();
  }
});

function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.slice(1));
}

const fenced = async () => {
  expect(await run('--apply')).toBe(0);
  expect(await run('--fence', '--apply')).toBe(0);
};

describe('audit migrate on a split chain', () => {
  it.each([
    ['absent', [migrateServer]],
    ['empty', [migrateServer, migrateAudit]],
  ])(
    'records the current hash version from seq 1 when the main audit_log is %s',
    async (_, migrators) => {
      const fresh = await createTestDb(migrators);
      const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
      const freshRoles = [`audit_w_${suffix}`, `audit_s_${suffix}`];
      const freshAudit = `${databaseName(fresh.url)}_a`;
      const login = (role: string, database: string) => {
        const url = new URL(withDatabase(fresh.url, database));
        url.username = role;
        url.password = randomBytes(12).toString('hex');
        return url.toString();
      };
      try {
        await migrateAudit({
          adminUrl: fresh.url,
          auditUrl: login(freshRoles[0] ?? '', freshAudit),
          shipperUrl: login(freshRoles[1] ?? '', databaseName(fresh.url)),
        });

        const { rows } = await pool(withDatabase(fresh.url, freshAudit)).query<{
          version: number;
          from_seq: string;
        }>('SELECT version, from_seq FROM audit_hash_epoch ORDER BY version');
        expect(rows.map((row) => [row.version, Number(row.from_seq)])).toEqual([[HASH_VERSION, 1]]);
        expect(
          (await pool(withDatabase(db.url, auditDatabase)).query('SELECT 1 FROM audit_hash_epoch'))
            .rowCount,
        ).toBe(0);
      } finally {
        for (const created of pools.splice(0)) {
          await created.end().catch(() => undefined);
        }
        await fresh.drop();
        const admin = new Pool({ connectionString: adminOf(fresh.url) });
        try {
          await admin.query(`DROP DATABASE IF EXISTS "${freshAudit}" WITH (FORCE)`);
          await admin.query(`DROP DATABASE IF EXISTS "${databaseName(fresh.url)}" WITH (FORCE)`);
          for (const role of freshRoles) {
            await admin.query(`DROP ROLE IF EXISTS "${role}"`);
          }
        } finally {
          await admin.end();
        }
      }
    },
  );
});

describe('openora-audit-copy --retire', () => {
  it('drops the fenced main audit_log once the audit database holds it, and shipping goes on', async () => {
    await fenced();
    const main = pool(db.url);

    expect(await run('--retire')).toBe(0);
    expect(printed()).toContain(
      'retire: main audit_log rows to retire: 3 (dry run, nothing written)',
    );
    expect(await tableExists(main, 'public.audit_log')).toBe(true);

    expect(await run('--retire', '--apply')).toBe(0);

    expect(printed()).toContain(
      'verify audit: valid (full chain, hash epochs v2 from seq 1, 0 rows by the legacy date rule)',
    );
    expect(printed()).toMatch(/main: rows=3 head=3:/);
    expect(printed()).toMatch(/audit: rows=3 head=3:/);
    expect(printed()).toContain('retire: main audit_log rows retired: 3 (applied)');
    expect(await tableExists(main, 'public.audit_log')).toBe(false);
    expect(await tableExists(main, 'public.audit_log_seq_seq')).toBe(false);
    expect(await tableExists(main, 'drizzle.__drizzle_migrations_audit')).toBe(false);
    expect(await tableExists(main, 'public.audit_hash_epoch')).toBe(false);
    const { rows: epochs } = await auditAdmin().query(
      'SELECT version, from_seq::int AS "fromSeq" FROM audit_hash_epoch',
    );
    expect(epochs).toEqual([{ version: 2, fromSeq: 1 }]);
    const { rows: functions } = await main.query<{ name: string }>(
      `SELECT proname AS name FROM pg_proc
        WHERE proname IN ('audit_outbox_entry_chained', 'audit_log_moved_deny', 'audit_log_deny_mutation', 'audit_hash_epoch_in_order')`,
    );
    expect(functions.map(({ name }) => name)).toEqual(['audit_log_deny_mutation']);
    const { rows: types } = await main.query(
      "SELECT 1 FROM pg_type WHERE typname = 'audit_actor_type'",
    );
    expect(types).toHaveLength(0);

    await enqueue('rate.after-retire');
    await ship();
    expect(await rowCount(main, 'audit_outbox')).toBe(0);
    const audit = auditAdmin();
    expect(await rowCount(audit, 'audit_log')).toBe(4);
    await expect(main.query('DELETE FROM audit_outbox_rejected')).rejects.toThrow(/append-only/);
  });

  it('holds the migration lock, the chain lock and the table lock while it drops', async () => {
    await fenced();
    const observer = pool(db.url);
    const held: { locktype: string; mode: string }[] = [];

    expect(
      await auditCopy(['--retire', '--apply'], env, {
        beforeRetire: async () => {
          const { rows } = await observer.query<{ locktype: string; mode: string }>(
            `SELECT locktype, mode FROM pg_locks
              WHERE granted AND pid <> pg_backend_pid()
                AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                AND (locktype = 'advisory' OR relation = 'audit_log'::regclass)`,
          );
          held.push(...rows);
        },
      }),
    ).toBe(0);

    expect(held.filter(({ locktype }) => locktype === 'advisory')).toHaveLength(2);
    expect(held).toContainEqual({ locktype: 'relation', mode: 'ExclusiveLock' });
  });

  it('is idempotent and leaves the main database without the legacy chain on the next migrate', async () => {
    await fenced();
    expect(await run('--retire', '--apply')).toBe(0);

    expect(await run('--retire', '--apply')).toBe(0);
    expect(printed()).toContain('main audit_log: already retired');
    expect(printed()).toContain('retire: main audit_log rows retired: 0 (applied)');
    await migrateAudit({
      adminUrl: db.url,
      auditUrl: env['AUDIT_DATABASE_URL'],
      shipperUrl: env['AUDIT_SHIPPER_DATABASE_URL'],
    });
    await expect(migrateAudit(db.url)).rejects.toThrow(/database of its own/);

    expect(await tableExists(pool(db.url), 'public.audit_log')).toBe(false);
  });

  it.each([
    ['a copy', ['--apply']],
    ['a fence', ['--fence', '--apply']],
    ['a drain back', ['--drain-outbox', '--apply']],
  ])('refuses %s once the main audit_log is retired', async (_label, argv) => {
    await fenced();
    expect(await run('--retire', '--apply')).toBe(0);

    expect(await refusal(argv)).toMatch(/was retired/);
  });

  it('refuses on a main database that is not split', async () => {
    await fenced();
    await pool(db.url).query(UNMARK_SPLIT);

    expect(await refusal(['--retire', '--apply'])).toMatch(/the main database is not split/);

    expect(await tableExists(pool(db.url), 'public.audit_log')).toBe(true);
  });

  it('refuses while the main audit_log is not fenced', async () => {
    expect(await run('--apply')).toBe(0);

    expect(await refusal(['--retire', '--apply'])).toMatch(
      /the main audit_log is not fenced: run openora-audit-copy --fence --apply first/,
    );

    expect(await tableExists(pool(db.url), 'public.audit_log')).toBe(true);
  });

  it.each([
    ['its fence', UNFENCE, /the main audit_log lost its fence/],
    ['the split', UNMARK_SPLIT, /the main database is not split/],
  ])('refuses when the main database loses %s before the lock', async (_label, sql, message) => {
    await fenced();
    const other = pool(db.url);

    expect(
      await refusal(['--retire', '--apply'], {
        beforeRetireLock: async () => void (await other.query(sql)),
      }),
    ).toMatch(message);

    expect(await tableExists(other, 'public.audit_log')).toBe(true);
  });

  it('refuses when the audit database holds a valid chain that is not the main one', async () => {
    await fenced();
    const audit = auditAdmin();
    await audit.query('ALTER TABLE audit_log DISABLE TRIGGER USER');
    await audit.query('DELETE FROM audit_log');
    await audit.query(
      'ALTER TABLE audit_log ENABLE ALWAYS TRIGGER audit_log_append_only, ENABLE ALWAYS TRIGGER audit_log_no_truncate',
    );
    await drizzle(audit, { casing: 'snake_case' }).transaction((tx) =>
      appendAuditEntries(
        tx,
        ['four', 'five', 'six'].map((action) => ({
          eventId: randomUUID(),
          entry: {
            ...entry(`rate.${action}`),
            correlationId: null,
            createdAt: new Date().toISOString(),
          },
        })),
      ),
    );

    expect(await refusal(['--retire', '--apply'])).toMatch(
      /does not hold the main audit_log rows after seq 0 up to 3 as they are/,
    );

    expect(await tableExists(pool(db.url), 'public.audit_log')).toBe(true);
  });

  it('refuses a dry run when a row of the audit database differs from the main one', async () => {
    await fenced();
    const audit = auditAdmin();
    await audit.query('ALTER TABLE audit_log DISABLE TRIGGER USER');
    await audit.query("UPDATE audit_log SET action = 'rate.forged' WHERE seq = 2");
    await audit.query(
      'ALTER TABLE audit_log ENABLE ALWAYS TRIGGER audit_log_append_only, ENABLE ALWAYS TRIGGER audit_log_no_truncate',
    );

    expect(await refusal(['--retire'])).toMatch(
      /does not hold the main audit_log rows after seq 0 up to 3 as they are/,
    );
  });

  it('refuses when a row of the main audit_log is missing from the audit database', async () => {
    await fenced();
    const audit = auditAdmin();
    await audit.query('ALTER TABLE audit_log DISABLE TRIGGER USER');
    await audit.query('DELETE FROM audit_log WHERE seq = (SELECT max(seq) FROM audit_log)');
    await audit.query(
      'ALTER TABLE audit_log ENABLE ALWAYS TRIGGER audit_log_append_only, ENABLE ALWAYS TRIGGER audit_log_no_truncate',
    );

    const missing = /does not hold the main audit_log rows after seq 0 up to 3/;
    expect(await refusal(['--retire'])).toMatch(missing);
    expect(await refusal(['--retire', '--apply'])).toMatch(missing);

    expect(await tableExists(pool(db.url), 'public.audit_log')).toBe(true);
  });

  it('refuses while the main audit_log holds a hash epoch the audit database lacks', async () => {
    await fenced();
    await pool(db.url).query('INSERT INTO audit_hash_epoch (version, from_seq) VALUES (3, 10)');

    expect(await refusal(['--retire'])).toContain(
      'the audit database lacks hash epochs of the main audit_log: run openora-audit-copy --apply first',
    );
  });

  it('refuses when the hash epochs of the two databases differ', async () => {
    await fenced();
    await pool(db.url).query('INSERT INTO audit_hash_epoch (version, from_seq) VALUES (3, 10)');
    await auditAdmin().query('INSERT INTO audit_hash_epoch (version, from_seq) VALUES (3, 11)');

    expect(await refusal(['--retire'])).toContain(
      'audit_hash_epoch differs in the source (v2 from seq 1, v3 from seq 10) and the target (v2 from seq 1, v3 from seq 11)',
    );
  });

  it('retires a main database that never held the hash epoch table', async () => {
    await pool(db.url).query('DROP TABLE audit_hash_epoch');
    await fenced();

    expect(await run('--retire', '--apply')).toBe(0);
    expect(printed()).toContain('verify audit: valid (full chain, legacy date rule off)');
    expect(printed()).toContain('retire: main audit_log rows retired: 3 (applied)');
    expect(await rowCount(auditAdmin(), 'audit_hash_epoch')).toBe(0);
  });

  it('names the legacy date cutoff it verified with before any epoch is sealed', async () => {
    await pool(db.url).query('DROP TABLE audit_hash_epoch');
    await fenced();

    expect(await run('--retire', '--apply', '--legacy-dates-before-seq', '2')).toBe(0);
    expect(printed()).toContain(
      'verify audit: valid (full chain, 0 rows before seq 2 by the legacy date rule)',
    );
  });
});

describe('openora-audit-copy --seal-hash-epochs on a split main', () => {
  it('seals the audit database once it holds the fenced main audit_log, then leaves it as it is', async () => {
    await unsealMain();
    await fenced();
    stdout.length = 0;

    expect(await run('--seal-hash-epochs', '--apply')).toBe(0);
    expect(printed()).toBe('seal: hash version 2 from seq 1 (applied)\n');
    expect(await rowCount(pool(db.url), 'audit_hash_epoch')).toBe(0);
    stdout.length = 0;

    expect(await run('--seal-hash-epochs', '--apply')).toBe(0);
    expect(printed()).toBe('hash epochs: sealed already (v2 from seq 1)\n');
  });

  it('refuses before the main audit_log is fenced', async () => {
    await unsealMain();
    expect(await run('--apply')).toBe(0);

    expect(await refusal(['--seal-hash-epochs', '--apply'])).toContain(
      'the main audit_log is not fenced: run openora-audit-copy --apply --fence before sealing',
    );
    expect(await rowCount(auditAdmin(), 'audit_hash_epoch')).toBe(0);
  });

  it('refuses while the audit database lacks the head of the fenced main audit_log', async () => {
    await unsealMain();
    await fenced();
    const main = pool(db.url);
    await main.query(UNFENCE);
    await db.drizzle.db.transaction((tx) =>
      appendAuditEntries(tx, [
        {
          eventId: randomUUID(),
          entry: {
            ...entry('rate.late'),
            correlationId: null,
            createdAt: new Date().toISOString(),
          },
        },
      ]),
    );
    await main.query(`ALTER TABLE audit_log ENABLE ALWAYS TRIGGER ${CHAIN_MOVED_TRIGGER}`);

    expect(await refusal(['--seal-hash-epochs', '--apply'])).toContain(
      'the audit database lacks seq 4 of the fenced main audit_log: run openora-audit-copy --apply --fence before sealing',
    );
    expect(await rowCount(auditAdmin(), 'audit_hash_epoch')).toBe(0);
  });

  it('copies nothing into a sealed audit database while main rows remain to copy', async () => {
    await unsealMain();
    expect(await run('--apply')).toBe(0);
    await auditAdmin().query('INSERT INTO audit_hash_epoch (version, from_seq) VALUES (2, 1)');
    expect(await run('--apply')).toBe(0);
    await db.drizzle.db.transaction((tx) =>
      appendAuditEntries(tx, [
        {
          eventId: randomUUID(),
          entry: {
            ...entry('rate.late'),
            correlationId: null,
            createdAt: new Date().toISOString(),
          },
        },
      ]),
    );

    expect(await refusal(['--apply'])).toContain(
      'the audit database records hash epochs the main audit_log lacks (v2 from seq 1): copy nothing into a sealed chain; seal the main database with --seal-hash-epochs before splitting it again',
    );
    expect(await rowCount(auditAdmin(), 'audit_log')).toBe(3);
  });

  it('refuses without the audit database url', async () => {
    await fenced();
    delete env['AUDIT_DATABASE_URL'];

    expect(await refusal(['--seal-hash-epochs'])).toContain(
      'AUDIT_DATABASE_URL is required: the chain lives in a database of its own',
    );
  });
});
