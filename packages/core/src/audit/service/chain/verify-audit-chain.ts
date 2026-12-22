import { eq, gt } from 'drizzle-orm';
import { type DrizzleDb, foldAsync, walkPages } from '@openora/core/server';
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

type ChainWalk = {
  prevHash: AuditLog['hash'] | null;
  legacyDateRows: number;
  lastLegacyDateSeq: AuditLog['seq'] | null;
  broken: AuditLog | null;
};

type HashRules = { epochs: readonly HashEpoch[]; legacyDates: LegacyDateRule };

function checkRowHash(
  walk: ChainWalk,
  row: AuditLog,
  { epochs, legacyDates }: HashRules,
): ChainWalk {
  const match = rowHashMatch(row, hashVersionAt(row.seq, epochs, legacyDates));
  if (match === 'mismatch') {
    return { ...walk, broken: row };
  }
  const isLegacyDate = match === 'legacyDate';
  return {
    ...walk,
    prevHash: row.hash,
    legacyDateRows: walk.legacyDateRows + Number(isLegacyDate),
    lastLegacyDateSeq: isLegacyDate ? row.seq : walk.lastLegacyDateSeq,
  };
}

function checkLink(walk: ChainWalk, row: AuditLog, rules: HashRules): ChainWalk {
  if (walk.broken) {
    return walk;
  }
  return row.prevHash === walk.prevHash ? checkRowHash(walk, row, rules) : { ...walk, broken: row };
}

function rowsAfter(db: DrizzleDb, startSeq: AuditLog['seq'] | null) {
  return walkPages({
    read: (after: AuditLog['seq'] | null) => {
      const cursor = after ?? startSeq;
      return db
        .select()
        .from(auditLog)
        .where(cursor === null ? undefined : gt(auditLog.seq, cursor))
        .orderBy(auditLog.seq)
        .limit(VERIFY_CHUNK_SIZE);
    },
    next: (rows) => (rows.length < VERIFY_CHUNK_SIZE ? null : rows.at(-1)?.seq),
  });
}

export async function verifyAuditChain(
  db: DrizzleDb,
  anchor?: AuditChainAnchor,
  legacyDates: LegacyDateRule = {},
): Promise<AuditChainVerdict> {
  const rules = { epochs: await hashEpochsOf(db), legacyDates };
  const unwalked: ChainWalk = {
    prevHash: null,
    legacyDateRows: 0,
    lastLegacyDateSeq: null,
    broken: null,
  };
  const countOf = ({ legacyDateRows, lastLegacyDateSeq }: ChainWalk) => ({
    legacyDateRows,
    lastLegacyDateSeq,
    hashEpochs: rules.epochs,
  });
  const [anchorRow] = anchor
    ? await db.select().from(auditLog).where(eq(auditLog.seq, anchor.fromSeq)).limit(1)
    : [];
  const seed =
    anchorRow && anchorRow.hash === anchor?.fromHash
      ? checkRowHash(unwalked, anchorRow, rules)
      : unwalked;
  if (anchor && seed.prevHash === null) {
    return {
      valid: false,
      firstBrokenSeq: anchor.fromSeq,
      rowId: anchorRow?.id ?? null,
      ...countOf(seed),
    };
  }
  const walked = await foldAsync(rowsAfter(db, anchorRow?.seq ?? null), {
    seed,
    step: (walk, rows) => rows.reduce((current, row) => checkLink(current, row, rules), walk),
    until: ({ broken }) => broken !== null,
  });
  return walked.broken
    ? {
        valid: false,
        firstBrokenSeq: walked.broken.seq,
        rowId: walked.broken.id,
        ...countOf(walked),
      }
    : { valid: true, ...countOf(walked) };
}
