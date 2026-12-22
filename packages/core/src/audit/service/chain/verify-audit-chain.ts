import { eq, gt } from 'drizzle-orm';
import type { DrizzleDb } from '@openora/core/server';
import { type AuditLog, auditLog } from '../../schema/index.js';
import {
  type HashEpoch,
  type LegacyDateRule,
  hashEpochsOf,
  hashVersionAt,
} from './hash-version-at.js';
import { rowHashMatch } from './row-hash-match.js';

const VERIFY_CHUNK_SIZE = 1_000;

export type AuditChainAnchor = { fromSeq: AuditLog['seq']; fromHash: AuditLog['hash'] };

type LegacyDateCount = {
  legacyDateRows: number;
  lastLegacyDateSeq: AuditLog['seq'] | null;
  hashEpochs: HashEpoch[];
};

export type AuditChainVerdict =
  | ({ valid: true } & LegacyDateCount)
  | ({
      valid: false;
      firstBrokenSeq: AuditLog['seq'];
      rowId: AuditLog['id'] | null;
    } & LegacyDateCount);

export async function verifyAuditChain(
  db: DrizzleDb,
  anchor?: AuditChainAnchor,
  legacyDates: LegacyDateRule = {},
): Promise<AuditChainVerdict> {
  let expectedPrevHash: string | null = null;
  let cursor: number | null = null;
  const count: LegacyDateCount = {
    legacyDateRows: 0,
    lastLegacyDateSeq: null,
    hashEpochs: await hashEpochsOf(db),
  };
  const intact = (row: AuditLog) => {
    const match = rowHashMatch(row, hashVersionAt(row.seq, count.hashEpochs, legacyDates));
    if (match === 'legacyDate') {
      count.legacyDateRows += 1;
      count.lastLegacyDateSeq = row.seq;
    }
    return match !== 'mismatch';
  };
  if (anchor) {
    const [row] = await db.select().from(auditLog).where(eq(auditLog.seq, anchor.fromSeq)).limit(1);
    if (!row || row.hash !== anchor.fromHash || !intact(row)) {
      return {
        valid: false,
        firstBrokenSeq: anchor.fromSeq,
        rowId: row?.id ?? null,
        ...count,
      };
    }
    expectedPrevHash = row.hash;
    cursor = row.seq;
  }
  for (;;) {
    const rows = await db
      .select()
      .from(auditLog)
      .where(cursor === null ? undefined : gt(auditLog.seq, cursor))
      .orderBy(auditLog.seq)
      .limit(VERIFY_CHUNK_SIZE);
    for (const row of rows) {
      if (row.prevHash !== expectedPrevHash || !intact(row)) {
        return { valid: false, firstBrokenSeq: row.seq, rowId: row.id, ...count };
      }
      expectedPrevHash = row.hash;
      cursor = row.seq;
    }
    if (rows.length < VERIFY_CHUNK_SIZE) {
      return { valid: true, ...count };
    }
  }
}
