import { desc, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type DrizzleTx, withAdvisoryXactLock, noteAuditWrite } from '@openora/core/server';
import { auditLog, type AuditLog, HASH_VERSION, CHAIN_SPLIT_SQL } from '../../schema/index.js';
import { MAX_ROWS_PER_INSERT } from '../outbox/enqueue-audit-in-transaction.js';
import {
  type OutboxEntry,
  type ShippableEntry,
  OutboxEntrySchema,
  type RecordInput,
  outboxEntry,
} from '../outbox/outbox-entry.js';
import { HashVersionPendingError } from './chain.errors.js';
import { computeHash } from './compute-hash.js';
import { hashEpochsOf } from './hash-version-at.js';

function latestChainHash(txn: DrizzleTx) {
  return txn
    .select({ hash: auditLog.hash })
    .from(auditLog)
    .orderBy(desc(auditLog.seq))
    .limit(1)
    .then(([latest]) => latest?.hash ?? null);
}

const snapshot = (value: OutboxEntry['before']) => (value ?? null) as AuditLog['before'];

function chainedRow(
  { eventId, entry }: { eventId: ShippableEntry['eventId']; entry: OutboxEntry },
  { seq, prevHash }: { seq: number; prevHash: string | null },
) {
  const id = randomUUID();
  const createdAt = new Date(entry.createdAt);
  const before = snapshot(entry.before);
  const after = snapshot(entry.after);
  const hash = computeHash({
    id,
    actorId: entry.actorId ?? null,
    actorType: entry.actorType,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    before,
    after,
    result: entry.result ?? null,
    seq,
    createdAt: createdAt.toISOString(),
    prevHash,
  });
  return { ...entry, before, after, eventId, id, seq, prevHash, createdAt, hash };
}

export async function appendAuditEntries(
  txn: DrizzleTx,
  entries: readonly ShippableEntry[],
): Promise<AuditLog[]> {
  const parsed = entries.map(({ eventId, entry }) => ({
    eventId,
    entry: OutboxEntrySchema.parse(entry),
  }));
  if (parsed.length === 0) {
    return [];
  }
  return withAdvisoryXactLock(txn, 'audit_log', async () => {
    const shipped = new Set(
      (
        await txn
          .select({ eventId: auditLog.eventId })
          .from(auditLog)
          .where(
            inArray(
              auditLog.eventId,
              parsed.map(({ eventId }) => eventId),
            ),
          )
      ).map(({ eventId }) => eventId),
    );
    const fresh = parsed.filter(({ eventId }) => !shipped.has(eventId));
    if (fresh.length === 0) {
      return [];
    }
    const latestEpoch = (await hashEpochsOf(txn)).at(-1);
    if (latestEpoch && latestEpoch.version < HASH_VERSION) {
      throw new HashVersionPendingError(latestEpoch.version);
    }
    const headHash = await latestChainHash(txn);
    const { rows: reserved } = await txn.execute<{ seq: string | number }>(
      sql`SELECT nextval(pg_get_serial_sequence('audit_log', 'seq')) AS seq
          FROM generate_series(1, ${fresh.length}) ORDER BY seq`,
    );
    const rows: ReturnType<typeof chainedRow>[] = [];
    for (const [index, item] of fresh.entries()) {
      const seq = reserved[index]?.seq;
      if (seq === undefined) {
        throw new Error('audit_log: fewer sequence values were reserved than rows to append');
      }
      rows.push(chainedRow(item, { seq: Number(seq), prevHash: rows.at(-1)?.hash ?? headHash }));
    }
    const inserted: AuditLog[] = [];
    for (let start = 0; start < rows.length; start += MAX_ROWS_PER_INSERT) {
      inserted.push(
        ...(await txn
          .insert(auditLog)
          .values(rows.slice(start, start + MAX_ROWS_PER_INSERT))
          .returning()),
      );
    }
    return inserted;
  });
}

export async function chainMovedOut(tx: DrizzleTx): Promise<boolean> {
  const { rows } = await tx.execute<{ split: boolean }>(sql.raw(CHAIN_SPLIT_SQL));
  return rows[0]?.split ?? false;
}

export async function recordAuditInTransaction(
  txn: DrizzleTx,
  input: RecordInput,
): Promise<AuditLog> {
  if (await chainMovedOut(txn)) {
    throw new Error(
      'the audit chain of this database lives in a database of its own: append in a transaction on the audit database (AUDIT_DATABASE_URL)',
    );
  }
  const [row] = await appendAuditEntries(txn, [
    { eventId: randomUUID(), entry: outboxEntry(input) },
  ]);
  if (!row) {
    throw new Error('audit_log: the record was not appended');
  }
  noteAuditWrite(input.actorId);
  return row;
}
