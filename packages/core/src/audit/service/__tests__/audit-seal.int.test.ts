import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desc, sql } from 'drizzle-orm';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate as migrateAudit } from '../../migrate.js';
import { auditHashEpoch, auditLog } from '../../schema/index.js';
import { UNSEAL_HASH_EPOCHS_SQL } from './hash-epochs.fixture.js';
import { appendAuditEntries } from '../chain/append-audit-entries.js';
import { computeHash } from '../chain/compute-hash.js';
import { hashEpochsOf } from '../chain/hash-version-at.js';
import { verifyAuditChain } from '../chain/verify-audit-chain.js';
import { main as auditCopy } from '../copy/main.js';
import { type CopyHooks } from '../copy/copy.types.js';

const STORED_AT = '2026-03-01T10:20:30.000Z';

let db: TestDb;
let stdout: string[];

beforeEach(async () => {
  stdout = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
    stdout.push(String(line));
    return true;
  });
  db = await createTestDb([migrateServer, migrateAudit]);
  await db.drizzle.db.execute(sql.raw(UNSEAL_HASH_EPOCHS_SQL));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.drop();
});

const seal = (argv: string[] = [], hooks: CopyHooks = {}) =>
  auditCopy(['--seal-hash-epochs', ...argv], { DATABASE_ADMIN_URL: db.url }, hooks);

async function refusal(argv: string[], hooks: CopyHooks = {}): Promise<string> {
  const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    expect(await seal(argv, hooks)).toBe(1);
    return errors.mock.calls.map(([line]) => String(line)).join('');
  } finally {
    errors.mockRestore();
  }
}

const printed = () => stdout.join('');

async function insertRow(hashedAfter: Record<string, unknown>) {
  const [head] = await db.drizzle.db.select().from(auditLog).orderBy(desc(auditLog.seq)).limit(1);
  const fields = {
    id: randomUUID(),
    actorId: null,
    actorType: 'system' as const,
    action: 'rate.snapshot',
    resourceType: 'rate',
    resourceId: null,
    before: null,
    after: hashedAfter,
    result: null,
    seq: (head?.seq ?? 0) + 1,
    prevHash: head?.hash ?? null,
    createdAt: STORED_AT,
  };
  await db.drizzle.db.insert(auditLog).values({
    ...fields,
    after: { ...hashedAfter, rateAsOf: STORED_AT },
    createdAt: new Date(STORED_AT),
    hash: computeHash(fields),
  });
  await db.drizzle.db.execute(
    sql`SELECT setval(pg_get_serial_sequence('audit_log', 'seq'), ${fields.seq})`,
  );
  return fields.seq;
}

const legacyRow = () => insertRow({ rateAsOf: {} });
const currentRow = () => insertRow({ rateAsOf: STORED_AT });

const append = () =>
  db.drizzle.db.transaction((tx) =>
    appendAuditEntries(tx, [
      {
        eventId: randomUUID(),
        entry: {
          actorType: 'system',
          action: 'rate.snapshot',
          resourceType: 'rate',
          after: { rateAsOf: new Date(STORED_AT) },
          correlationId: null,
          createdAt: STORED_AT,
        },
      },
    ]),
  );

const epochs = () => hashEpochsOf(db.drizzle.db);

describe('openora-audit-copy --seal-hash-epochs', () => {
  it('seals the current hash version after the last legacy date row', async () => {
    await legacyRow();
    await currentRow();
    await legacyRow();
    await append();

    expect(await seal(['--legacy-dates-before-seq', '4'])).toBe(0);
    expect(printed()).toContain(
      'seal: hash version 2 would start at seq 4, 2 rows before seq 4 by the legacy date rule (dry run, nothing written)',
    );
    expect(await epochs()).toEqual([]);

    expect(await seal(['--apply', '--legacy-dates-before-seq', '4'])).toBe(0);
    expect(printed()).toContain('seal: hash version 2 from seq 4 (applied)');
    expect(await epochs()).toEqual([{ version: 2, fromSeq: 4 }]);
    expect(await verifyAuditChain(db.drizzle.db)).toMatchObject({
      valid: true,
      legacyDateRows: 2,
    });

    await append();
    expect(await epochs()).toEqual([{ version: 2, fromSeq: 4 }]);
  });

  it('seals from the first seq of a chain with no legacy date row', async () => {
    await currentRow();

    expect(await seal(['--apply'])).toBe(0);

    expect(printed()).toContain('seal: hash version 2 from seq 1 (applied)');
    expect(await epochs()).toEqual([{ version: 2, fromSeq: 1 }]);
  });

  it('refuses a legacy date row the cutoff does not cover and seals nothing', async () => {
    await legacyRow();
    const uncovered = await legacyRow();

    expect(await refusal(['--apply'])).toContain(
      'the chain is broken at seq 1: seal nothing, pass --legacy-dates-before-seq if rows before the date fix remain, else repair the chain first',
    );
    expect(await refusal(['--apply', '--legacy-dates-before-seq', String(uncovered)])).toContain(
      `the chain is broken at seq ${uncovered}: seal nothing, repair the chain first`,
    );
    expect(await refusal(['--legacy-dates-before-seq', String(uncovered)])).toContain(
      `the chain is broken at seq ${uncovered}: seal nothing, repair the chain first`,
    );
    expect(await epochs()).toEqual([]);
  });

  it('is idempotent once sealed', async () => {
    await legacyRow();
    expect(await seal(['--apply', '--legacy-dates-before-seq', '2'])).toBe(0);
    stdout.length = 0;

    expect(await seal(['--apply', '--legacy-dates-before-seq', '2'])).toBe(0);

    expect(printed()).toBe('hash epochs: sealed already (v2 from seq 2)\n');
    expect(await epochs()).toEqual([{ version: 2, fromSeq: 2 }]);
  });

  it('seals after a legacy date row written after the scan', async () => {
    await legacyRow();

    expect(
      await seal(['--apply', '--legacy-dates-before-seq', '3'], {
        beforeSeal: async () => void (await legacyRow()),
      }),
    ).toBe(0);

    expect(await epochs()).toEqual([{ version: 2, fromSeq: 3 }]);
    expect(await verifyAuditChain(db.drizzle.db)).toMatchObject({
      valid: true,
      legacyDateRows: 2,
    });
  });

  it('refuses when an epoch is written after the scan', async () => {
    await legacyRow();

    expect(
      await refusal(['--apply', '--legacy-dates-before-seq', '2'], {
        beforeSeal: async () =>
          void (await db.drizzle.db.insert(auditHashEpoch).values({ version: 1, fromSeq: 1 })),
      }),
    ).toContain('audit_hash_epoch was written while sealing: run --seal-hash-epochs again');
    expect(await epochs()).toEqual([{ version: 1, fromSeq: 1 }]);
  });

  it('refuses a broken chain and seals nothing', async () => {
    await legacyRow();
    const forged = await currentRow();
    await db.drizzle.db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER USER`);
    await db.drizzle.db.execute(
      sql`UPDATE audit_log SET action = 'rate.forged' WHERE seq = ${forged}`,
    );

    for (const argv of [[], ['--apply']]) {
      expect(await refusal([...argv, '--legacy-dates-before-seq', '2'])).toContain(
        `the chain is broken at seq ${forged}: seal nothing, repair the chain first`,
      );
    }
    expect(await epochs()).toEqual([]);
  });

  it('refuses when a row breaks after the scan', async () => {
    await legacyRow();
    const forged = await currentRow();

    expect(
      await refusal(['--apply', '--legacy-dates-before-seq', '2'], {
        beforeSeal: async () => {
          await db.drizzle.db.execute(sql`ALTER TABLE audit_log DISABLE TRIGGER USER`);
          await db.drizzle.db.execute(
            sql`UPDATE audit_log SET action = 'rate.forged' WHERE seq = ${forged}`,
          );
        },
      }),
    ).toContain(`the chain is broken at seq ${forged}`);
    expect(await epochs()).toEqual([]);
  });

  it('holds the chain lock while it records the epoch', async () => {
    await legacyRow();
    const held: string[] = [];

    expect(
      await seal(['--apply', '--legacy-dates-before-seq', '2'], {
        beforeSeal: async () => {
          const { rows } = await db.drizzle.db.execute<{ objid: string }>(
            sql`SELECT objid::text AS objid FROM pg_locks
                 WHERE locktype = 'advisory' AND granted AND pid <> pg_backend_pid()
                   AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                   AND objid = hashtext('audit_log')::oid`,
          );
          held.push(...rows.map(({ objid }) => objid));
        },
      }),
    ).toBe(0);

    expect(held).toHaveLength(1);
  });

  it('verifies a chain whose database lacks the epoch table by the legacy date cutoff', async () => {
    await legacyRow();
    await db.drizzle.db.execute(sql`DROP TABLE audit_hash_epoch`);

    expect(await verifyAuditChain(db.drizzle.db, undefined, { beforeSeq: 2 })).toEqual({
      valid: true,
      legacyDateRows: 1,
      lastLegacyDateSeq: 1,
      hashEpochs: [],
    });
  });
});
