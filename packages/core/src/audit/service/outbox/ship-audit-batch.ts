import * as z from 'zod';
import { sql, asc, inArray } from 'drizzle-orm';
import { createLogger, type DrizzleTx, type DrizzleDb, auditOutbox } from '@openora/core/server';
import { INSTANCE_SQL } from '../shared/instance-sql.js';
import { LEGACY_STATE_SQL, type LegacyState } from '../shared/legacy-state-sql.js';
import { appendAuditEntries, chainMovedOut } from '../chain/append-audit-entries.js';
import { type ShippableEntry, OutboxEntrySchema } from './outbox-entry.js';

export const SHIP_BATCH_SIZE = 1_000;

const SHIPPER_LOCK_KEY = 'audit_shipper';

const log = createLogger('audit-shipper');

type Rejection = { outboxId: number; eventId: string; error: string };

const CHAINED_WITH_OTHER_CONTENT = 'event_id already chained with different content';

type Shippable = ShippableEntry & { outboxId: number; raw: string };

async function chain(txn: DrizzleTx, shippable: Shippable[]): Promise<Rejection[]> {
  await appendAuditEntries(txn, shippable);
  if (shippable.length === 0) {
    return [];
  }
  const rows = shippable.map(({ outboxId, eventId, raw }) => ({ outboxId, eventId, entry: raw }));
  const { rows: unmatched } = await txn.execute<{ outboxId: string; eventId: string }>(sql`
    SELECT r."outboxId", r."eventId"
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r("outboxId" bigint, "eventId" uuid, entry text)
     WHERE NOT audit_outbox_entry_chained(r."eventId", r.entry::jsonb)`);
  return unmatched.map(({ outboxId, eventId }) => ({
    outboxId: Number(outboxId),
    eventId,
    error: CHAINED_WITH_OTHER_CONTENT,
  }));
}

async function instanceOf(tx: DrizzleTx): Promise<string | undefined> {
  const { rows } = await tx.execute<{ instance: string }>(sql.raw(INSTANCE_SQL));
  return rows[0]?.instance;
}

async function refuseChainBeforeCopy(main: DrizzleTx, chainTx: DrizzleTx): Promise<void> {
  const { rows: legacy } = await main.execute<LegacyState>(sql.raw(LEGACY_STATE_SQL));
  if (!legacy[0]?.present || (await instanceOf(main)) === (await instanceOf(chainTx))) {
    return;
  }
  const { rows: tail } = await main.execute<{ seq: string; hash: string }>(
    sql`SELECT seq::text AS seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1`,
  );
  if (!tail[0]) {
    return;
  }
  const { rows: copied } = await chainTx.execute<{ copied: boolean }>(
    sql`SELECT EXISTS (SELECT 1 FROM audit_log WHERE seq = ${tail[0].seq} AND hash = ${tail[0].hash}) AS copied`,
  );
  if (!copied[0]?.copied) {
    throw new Error(
      `the audit database lacks the main database's audit_log up to seq ${tail[0].seq}: copy the chain over before shipping`,
    );
  }
  if (!legacy[0].fenced) {
    throw new Error(
      'the main database audit_log is not fenced: copy the chain over before shipping (openora-audit-copy --fence --apply)',
    );
  }
}

type OutboxRow = Pick<typeof auditOutbox.$inferSelect, 'id' | 'eventId' | 'entry'> & {
  raw: string;
};

function sortBatch(batch: readonly OutboxRow[]) {
  const read = batch.map(({ id: outboxId, eventId, entry, raw }) => ({
    outboxId,
    eventId,
    raw,
    parsed: OutboxEntrySchema.safeParse(entry),
  }));
  return {
    shippable: read.flatMap(({ outboxId, eventId, raw, parsed }) =>
      parsed.success ? [{ outboxId, eventId, entry: parsed.data, raw }] : [],
    ),
    rejected: read.flatMap(({ outboxId, eventId, parsed }) =>
      parsed.success ? [] : [{ outboxId, eventId, error: z.prettifyError(parsed.error) }],
    ),
  };
}

async function chainInMainDatabase(tx: DrizzleTx, shippable: Shippable[], isIdle: boolean) {
  if (!isIdle && (await chainMovedOut(tx))) {
    throw new Error(
      'the audit chain of this database lives in a database of its own: ship with its chainDb (AUDIT_DRIZZLE) as the shipper role (AUDIT_SHIPPER_DRIZZLE)',
    );
  }
  return chain(tx, shippable);
}

function chainInAuditDatabase(tx: DrizzleTx, chainDb: DrizzleDb, shippable: Shippable[]) {
  return chainDb.transaction(async (chainTx) => {
    if (shippable.length > 0) {
      await refuseChainBeforeCopy(tx, chainTx);
    }
    return chain(chainTx, shippable);
  });
}

async function moveToRejected(tx: DrizzleTx, rejected: readonly Rejection[]): Promise<void> {
  await tx.execute(sql`
    INSERT INTO audit_outbox_rejected (outbox_id, event_id, entry, error, created_at)
    SELECT o.id, o.event_id, o.entry, r.error, o.created_at
      FROM audit_outbox o
      JOIN jsonb_to_recordset(${JSON.stringify(rejected)}::jsonb) AS r("outboxId" bigint, error text)
        ON r."outboxId" = o.id
    ON CONFLICT (outbox_id) DO NOTHING`);
}

export async function shipAuditBatch(
  db: DrizzleDb,
  { wait = false, chainDb = db }: { wait?: boolean; chainDb?: DrizzleDb } = {},
): Promise<number | null> {
  const result = await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ locked: boolean }>(
      wait
        ? sql`SELECT true AS locked FROM pg_advisory_xact_lock(hashtext(${SHIPPER_LOCK_KEY}))`
        : sql`SELECT pg_try_advisory_xact_lock(hashtext(${SHIPPER_LOCK_KEY})) AS locked`,
    );
    if (!rows[0]?.locked) {
      return null;
    }
    const batch = await tx
      .select({
        id: auditOutbox.id,
        eventId: auditOutbox.eventId,
        entry: auditOutbox.entry,
        raw: sql<string>`${auditOutbox.entry}::text`,
      })
      .from(auditOutbox)
      .orderBy(asc(auditOutbox.id))
      .limit(SHIP_BATCH_SIZE);
    const sorted = sortBatch(batch);
    const rejected = sorted.rejected.concat(
      await (chainDb === db
        ? chainInMainDatabase(tx, sorted.shippable, batch.length === 0)
        : chainInAuditDatabase(tx, chainDb, sorted.shippable)),
    );
    if (rejected.length > 0) {
      await moveToRejected(tx, rejected);
    }
    if (batch.length > 0) {
      await tx.delete(auditOutbox).where(
        inArray(
          auditOutbox.id,
          batch.map(({ id }) => id),
        ),
      );
    }
    return { size: batch.length, rejected };
  });
  if (!result) {
    return null;
  }
  for (const { outboxId, eventId, error } of result.rejected) {
    log.error({ outboxId, eventId, error }, 'audit outbox row moved to audit_outbox_rejected');
  }
  return result.size;
}
