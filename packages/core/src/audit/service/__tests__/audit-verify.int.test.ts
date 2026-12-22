import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { desc, sql } from 'drizzle-orm';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate as migrateAudit } from '../../migrate.js';
import { auditHashEpoch, auditLog, HASH_VERSION } from '../../schema/index.js';
import { UNSEAL_HASH_EPOCHS_SQL } from './hash-epochs.fixture.js';
import { appendAuditEntries } from '../chain/append-audit-entries.js';
import { computeHash } from '../chain/compute-hash.js';
import { hashEpochsOf } from '../chain/hash-version-at.js';
import { verifyAuditChain } from '../chain/verify-audit-chain.js';

const STORED_AT = '2026-03-01T10:20:30.000Z';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateAudit]);
  await db.drizzle.db.execute(sql.raw(UNSEAL_HASH_EPOCHS_SQL));
});

afterEach(async () => {
  await db.drop();
});

const appendWithDate = () =>
  db.drizzle.db.transaction((tx) =>
    appendAuditEntries(tx, [
      {
        eventId: randomUUID(),
        entry: {
          actorType: 'system',
          action: 'rate.snapshot',
          resourceType: 'rate',
          after: { rateAsOf: new Date(STORED_AT), rates: [{ at: new Date(STORED_AT) }] },
          correlationId: null,
          createdAt: STORED_AT,
        },
      },
    ]),
  );

async function insertRow(
  hashedAfter: Record<string, unknown>,
  storedAfter: Record<string, unknown>,
) {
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
    after: storedAfter,
    createdAt: new Date(STORED_AT),
    hash: computeHash(fields),
  });
  await db.drizzle.db.execute(
    sql`SELECT setval(pg_get_serial_sequence('audit_log', 'seq'), ${fields.seq})`,
  );
  return fields.seq;
}

describe('verifyAuditChain', () => {
  it('verifies a row appended with dates after a row hashed by the legacy date rule', async () => {
    await insertRow({ rateAsOf: {}, note: 'x' }, { rateAsOf: STORED_AT, note: 'x' });
    await appendWithDate();

    expect(await verifyAuditChain(db.drizzle.db, undefined, { beforeSeq: 2 })).toEqual({
      valid: true,
      legacyDateRows: 1,
      lastLegacyDateSeq: 1,
      hashEpochs: [],
    });
  });

  it('refuses a legacy date row when no cutoff is given', async () => {
    const legacy = await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });

    expect(await verifyAuditChain(db.drizzle.db)).toMatchObject({
      valid: false,
      firstBrokenSeq: legacy,
      legacyDateRows: 0,
    });
  });

  it('refuses a legacy date row appended at or after the cutoff seq', async () => {
    const legacy = await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });

    expect(await verifyAuditChain(db.drizzle.db, undefined, { beforeSeq: legacy })).toMatchObject({
      valid: false,
      firstBrokenSeq: legacy,
      legacyDateRows: 0,
    });
  });

  it('breaks at a row whose stored date differs from the one it was hashed with', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });
    const tampered = await insertRow(
      { rateAsOf: STORED_AT },
      { rateAsOf: '2026-03-02T10:20:30.000Z' },
    );

    expect(await verifyAuditChain(db.drizzle.db, undefined, { beforeSeq: 3 })).toMatchObject({
      valid: false,
      firstBrokenSeq: tampered,
      legacyDateRows: 1,
    });
  });
});

const addEpoch = (version: number, fromSeq: number) =>
  db.drizzle.db.insert(auditHashEpoch).values({ version, fromSeq });

const epochs = () => hashEpochsOf(db.drizzle.db);

describe('audit hash epochs', () => {
  it('records the current hash version from seq 1 when migrate finds an empty chain', async () => {
    await migrateAudit(db.url);
    await migrateAudit(db.url);
    await appendWithDate();

    expect(await epochs()).toEqual([{ version: HASH_VERSION, fromSeq: 1 }]);
    expect(await verifyAuditChain(db.drizzle.db)).toMatchObject({ valid: true, legacyDateRows: 0 });
  });

  it('records no epoch when migrate finds an unsealed chain with rows', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });

    await migrateAudit(db.url);

    expect(await epochs()).toEqual([]);
  });

  it('records the current hash version after the last reserved seq when migrate finds an older epoch', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });
    await addEpoch(1, 1);
    await db.drizzle.db.execute(sql`SELECT nextval(pg_get_serial_sequence('audit_log', 'seq'))`);

    await migrateAudit(db.url);
    await migrateAudit(db.url);
    const [appended] = await appendWithDate();

    expect(await epochs()).toEqual([
      { version: 1, fromSeq: 1 },
      { version: HASH_VERSION, fromSeq: 3 },
    ]);
    expect(appended?.seq).toBe(3);
    expect(await verifyAuditChain(db.drizzle.db)).toMatchObject({ valid: true, legacyDateRows: 1 });
  });

  it('refuses to append under an older epoch until migrate records the current hash version', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });
    await addEpoch(1, 1);

    await expect(appendWithDate()).rejects.toThrow(
      `audit_hash_epoch ends at hash version 1, this build hashes with version ${HASH_VERSION}: run the audit migrate before this build appends`,
    );
    expect(await db.drizzle.db.$count(auditLog)).toBe(1);

    await migrateAudit(db.url);
    const [appended] = await appendWithDate();

    expect(appended?.seq).toBe(2);
    expect(await verifyAuditChain(db.drizzle.db)).toMatchObject({ valid: true, legacyDateRows: 1 });
  });

  it('records the current hash version after an older epoch no row has reached yet', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });
    await addEpoch(1, 5);

    await migrateAudit(db.url);
    const [appended] = await appendWithDate();

    expect(await epochs()).toEqual([
      { version: 1, fromSeq: 5 },
      { version: HASH_VERSION, fromSeq: 6 },
    ]);
    expect(appended?.seq).toBe(6);
  });

  it('records no epoch while an unsealed chain still carries rows before it', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });
    await appendWithDate();

    expect(await epochs()).toEqual([]);
  });

  it('verifies legacy rows before a sealed epoch with no cutoff given', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });
    await addEpoch(HASH_VERSION, 2);
    await appendWithDate();

    expect(await verifyAuditChain(db.drizzle.db)).toEqual({
      valid: true,
      legacyDateRows: 1,
      lastLegacyDateSeq: 1,
      hashEpochs: [{ version: HASH_VERSION, fromSeq: 2 }],
    });
  });

  it('refuses a legacy date row after the epoch even when the cutoff covers it', async () => {
    await appendWithDate();
    await addEpoch(HASH_VERSION, 1);
    const legacy = await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });

    expect(
      await verifyAuditChain(db.drizzle.db, undefined, { beforeSeq: legacy + 1 }),
    ).toMatchObject({ valid: false, firstBrokenSeq: legacy, legacyDateRows: 0 });
  });

  it('refuses to verify or append under a hash version this build does not know', async () => {
    await appendWithDate();
    await addEpoch(HASH_VERSION + 1, 2);
    const unknown = `audit_hash_epoch names hash version ${HASH_VERSION + 1}, this build hashes with version ${HASH_VERSION}: deploy the build that knows it`;

    await expect(verifyAuditChain(db.drizzle.db)).rejects.toThrow(unknown);
    await expect(appendWithDate()).rejects.toThrow(unknown);
    expect(await db.drizzle.db.$count(auditLog)).toBe(1);
  });

  it.each([
    ['an older version', 1, 5],
    ['the same version', HASH_VERSION, 5],
    ['an earlier seq', HASH_VERSION + 1, 1],
    ['the same seq', HASH_VERSION + 1, 2],
  ])('refuses an epoch with %s', async (_, version, fromSeq) => {
    await addEpoch(HASH_VERSION, 2);

    await expect(addEpoch(version, fromSeq)).rejects.toThrow();
    expect(await epochs()).toEqual([{ version: HASH_VERSION, fromSeq: 2 }]);
  });

  it('refuses an epoch from a role that does not own the audit tables', async () => {
    const role = `audit_epoch_${randomUUID().replaceAll('-', '').slice(0, 12)}`;

    await expect(
      db.drizzle.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`CREATE ROLE ${role} NOLOGIN`));
        await tx.execute(sql.raw(`GRANT SELECT, INSERT ON audit_hash_epoch TO ${role}`));
        await tx.execute(sql.raw(`SET LOCAL ROLE ${role}`));
        await tx.insert(auditHashEpoch).values({ version: HASH_VERSION, fromSeq: 1 });
      }),
    ).rejects.toMatchObject({
      cause: {
        message: 'audit_hash_epoch: only the owner of the audit tables records a hash epoch',
      },
    });
    expect(await epochs()).toEqual([]);
  });

  it.each([
    ['update', sql`UPDATE audit_hash_epoch SET from_seq = 1`],
    ['delete', sql`DELETE FROM audit_hash_epoch`],
    ['truncate', sql`TRUNCATE audit_hash_epoch`],
  ])('refuses to %s an epoch', async (_, statement) => {
    await addEpoch(HASH_VERSION, 2);

    await expect(db.drizzle.db.execute(statement)).rejects.toThrow();
    expect(await epochs()).toEqual([{ version: HASH_VERSION, fromSeq: 2 }]);
  });
});
