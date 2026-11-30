import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { desc } from 'drizzle-orm';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate as migrateAudit } from '../../migrate.js';
import { auditLog } from '../../schema/index.js';
import { appendAuditEntries, computeHash, verifyAuditChain } from '../audit.service.js';

const STORED_AT = '2026-03-01T10:20:30.000Z';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateAudit]);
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
  return fields.seq;
}

const AFTER_STORED = new Date(Date.parse(STORED_AT) + 1);

describe('verifyAuditChain', () => {
  it('verifies a row appended with dates and counts a row hashed by the legacy date rule', async () => {
    await appendWithDate();
    await insertRow({ rateAsOf: {}, note: 'x' }, { rateAsOf: STORED_AT, note: 'x' });

    expect(await verifyAuditChain(db.drizzle.db, undefined, { before: AFTER_STORED })).toEqual({
      valid: true,
      legacyDateRows: 1,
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

  it('refuses a legacy date row created at or after the cutoff', async () => {
    const legacy = await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });

    expect(
      await verifyAuditChain(db.drizzle.db, undefined, { before: new Date(STORED_AT) }),
    ).toMatchObject({ valid: false, firstBrokenSeq: legacy, legacyDateRows: 0 });
  });

  it('breaks at a row whose stored date differs from the one it was hashed with', async () => {
    await insertRow({ rateAsOf: {} }, { rateAsOf: STORED_AT });
    const tampered = await insertRow(
      { rateAsOf: STORED_AT },
      { rateAsOf: '2026-03-02T10:20:30.000Z' },
    );

    expect(
      await verifyAuditChain(db.drizzle.db, undefined, { before: AFTER_STORED }),
    ).toMatchObject({
      valid: false,
      firstBrokenSeq: tampered,
      legacyDateRows: 1,
    });
  });
});
