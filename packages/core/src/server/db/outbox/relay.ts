import {
  createCell,
  type Cell,
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  type MessageBrokerAdapter,
  type EventEnvelope,
} from '@openora/core/contracts';
import { and, asc, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { createLogger } from '../../kernel/logger.js';
import { foldAsync } from '../../kernel/fold-async.js';
import { EVENT_RETENTION_MS } from '../../kernel/event-bus.js';
import { eventOutbox, processedEvents, type EventOutboxRow } from './schema.js';
import type { DrizzleDb } from '../drizzle.js';

const CLAIM_LEASE_MS = 30_000;
const PRUNE_INTERVAL_MS = HOUR_MS;
const PROCESSED_EVENTS_RETENTION_MS = EVENT_RETENTION_MS + DAY_MS;
const PUBLISH_BUDGET_MS = CLAIM_LEASE_MS / 2;
const LAG_CHECK_INTERVAL_MS = MINUTE_MS;
const LAG_THRESHOLD_MS = MINUTE_MS;

const logger = createLogger('outbox-relay');

type EventOutboxBacklog = { pending: number; oldestPendingAgeMs: number };

async function eventOutboxBacklog(db: DrizzleDb): Promise<EventOutboxBacklog> {
  const result = await db.execute<{ pending: number; oldest_pending_age_ms: number | null }>(sql`
    SELECT count(*)::int AS pending,
           (extract(epoch FROM now() - min(occurred_at)) * 1000)::float8 AS oldest_pending_age_ms
    FROM ${eventOutbox}
    WHERE ${isNull(eventOutbox.publishedAt)}
  `);
  const row = result.rows[0];
  return { pending: row?.pending ?? 0, oldestPendingAgeMs: row?.oldest_pending_age_ms ?? 0 };
}

export type OutboxRelayOptions = {
  intervalMs?: number;
  batchSize?: number;
  onError?: (err: unknown) => void;
};

type RelayState = {
  timer: ReturnType<typeof setInterval> | undefined;
  draining: boolean;
  lastPruneAt: number;
  lastLagCheckAt: number;
};

type RelayDeps = {
  db: DrizzleDb;
  broker: MessageBrokerAdapter;
  opts: OutboxRelayOptions;
  state: Cell<RelayState>;
};

type PublishOutcome = Record<'published' | 'unsent', EventOutboxRow['eventId'][]>;
type BatchBroker = Required<Pick<MessageBrokerAdapter, 'publishMany'>>;

export function toEnvelope(row: EventOutboxRow): EventEnvelope {
  return {
    eventId: row.eventId,
    topic: row.topic,
    payload: row.payload,
    occurredAt: row.occurredAt.toISOString(),
    schemaVersion: row.schemaVersion,
    ...(row.traceId ? { traceId: row.traceId } : {}),
    ...(row.correlationId ? { correlationId: row.correlationId } : {}),
    ...(row.orderingKey ? { orderingKey: row.orderingKey } : {}),
  };
}

export async function oldestUnrelayedEvent(
  db: DrizzleDb,
): Promise<Pick<EventOutboxRow, 'eventId' | 'occurredAt'> | undefined> {
  const [row] = await db
    .select({ eventId: eventOutbox.eventId, occurredAt: eventOutbox.occurredAt })
    .from(eventOutbox)
    .where(isNull(eventOutbox.publishedAt))
    .orderBy(asc(eventOutbox.occurredAt))
    .limit(1);
  return row;
}

export type OutboxRelay = ReturnType<typeof createOutboxRelay>;

async function claimBatch({ db, opts }: RelayDeps): Promise<EventOutboxRow[]> {
  const leaseExpiredBefore = sql`now() - ${CLAIM_LEASE_MS} * interval '1 millisecond'`;
  const claimable = db
    .select({ eventId: eventOutbox.eventId })
    .from(eventOutbox)
    .where(
      and(
        isNull(eventOutbox.publishedAt),
        or(isNull(eventOutbox.claimedAt), lt(eventOutbox.claimedAt, leaseExpiredBefore)),
      ),
    )
    .orderBy(asc(eventOutbox.occurredAt), sql`${eventOutbox.seq} asc nulls first`)
    .limit(opts.batchSize ?? 100)
    .for('update', { skipLocked: true });
  const rows = await db
    .update(eventOutbox)
    .set({ claimedAt: sql`now()`, attempts: sql`${eventOutbox.attempts} + 1` })
    .where(inArray(eventOutbox.eventId, claimable))
    .returning();
  return rows.toSorted(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || (a.seq ?? -1) - (b.seq ?? -1),
  );
}

async function release({ db }: RelayDeps, eventIds: EventOutboxRow['eventId'][]): Promise<void> {
  if (eventIds.length === 0) {
    return;
  }
  await db
    .update(eventOutbox)
    .set({ claimedAt: null })
    .where(inArray(eventOutbox.eventId, eventIds));
}

async function publishRow(deps: RelayDeps, row: EventOutboxRow): Promise<boolean> {
  const { broker, opts } = deps;
  try {
    await broker.publish(toEnvelope(row));
    return true;
  } catch (err) {
    opts.onError?.(err);
    await release(deps, [row.eventId]).catch((releaseErr: unknown) => opts.onError?.(releaseErr));
    return false;
  }
}

const publishesTogether = (
  broker: MessageBrokerAdapter,
): broker is MessageBrokerAdapter & BatchBroker => broker.publishMany !== undefined;

async function publishTogether(
  { opts }: RelayDeps,
  batch: EventOutboxRow[],
  broker: BatchBroker,
): Promise<PublishOutcome> {
  const results = await broker.publishMany(batch.map(toEnvelope));
  const failures = results.flatMap((result) => (result.status === 'rejected' ? [result] : []));
  failures.forEach(({ reason }) => opts.onError?.(reason));
  const eventIdsWhere = (sent: boolean) =>
    batch
      .filter((_row, index) => (results[index]?.status === 'fulfilled') === sent)
      .map(({ eventId }) => eventId);
  return { published: eventIdsWhere(true), unsent: eventIdsWhere(false) };
}

function publishInTurn(deps: RelayDeps, batch: EventOutboxRow[]): Promise<PublishOutcome> {
  const deadline = Date.now() + PUBLISH_BUDGET_MS;
  return foldAsync(batch, {
    seed: { published: [], unsent: [] } as PublishOutcome,
    step: async (outcome, row) => {
      if (Date.now() > deadline) {
        return { ...outcome, unsent: [...outcome.unsent, row.eventId] };
      }
      return (await publishRow(deps, row))
        ? { ...outcome, published: [...outcome.published, row.eventId] }
        : outcome;
    },
  });
}

async function reportLagIfDue({ db, opts, state }: RelayDeps): Promise<void> {
  if (Date.now() - state.get().lastLagCheckAt < LAG_CHECK_INTERVAL_MS) {
    return;
  }
  state.update((prev) => ({ ...prev, lastLagCheckAt: Date.now() }));
  try {
    const backlog = await eventOutboxBacklog(db);
    if (backlog.oldestPendingAgeMs > LAG_THRESHOLD_MS) {
      logger.warn(
        { pending: backlog.pending, oldestPendingAgeMs: Math.round(backlog.oldestPendingAgeMs) },
        'event outbox lagging',
      );
    }
  } catch (err) {
    logger.error({ err }, 'event outbox lag check failed');
    opts.onError?.(err);
  }
}

async function pruneIfDue({ db, opts, state }: RelayDeps): Promise<void> {
  if (Date.now() - state.get().lastPruneAt < PRUNE_INTERVAL_MS) {
    return;
  }
  state.update((prev) => ({ ...prev, lastPruneAt: Date.now() }));
  try {
    await db
      .delete(eventOutbox)
      .where(lt(eventOutbox.publishedAt, new Date(Date.now() - EVENT_RETENTION_MS)));
    await db
      .delete(processedEvents)
      .where(lt(processedEvents.processedAt, new Date(Date.now() - PROCESSED_EVENTS_RETENTION_MS)));
  } catch (err) {
    opts.onError?.(err);
  }
}

async function publishBatch(deps: RelayDeps): Promise<number> {
  const batch = await claimBatch(deps);
  const { published, unsent } = publishesTogether(deps.broker)
    ? await publishTogether(deps, batch, deps.broker)
    : await publishInTurn(deps, batch);
  if (published.length > 0) {
    await deps.db
      .update(eventOutbox)
      .set({ publishedAt: sql`now()` })
      .where(inArray(eventOutbox.eventId, published));
  }
  await release(deps, unsent);
  return published.length;
}

export function createOutboxRelay(
  db: DrizzleDb,
  broker: MessageBrokerAdapter,
  opts: OutboxRelayOptions = {},
) {
  const state = createCell<RelayState>({
    timer: undefined,
    draining: false,
    lastPruneAt: 0,
    lastLagCheckAt: 0,
  });
  const deps: RelayDeps = { db, broker, opts, state };
  const patch = (next: Partial<RelayState>) => state.update((prev) => ({ ...prev, ...next }));

  async function drainUntilIdle(): Promise<void> {
    const batchSize = opts.batchSize ?? 100;
    for (;;) {
      const published = await drainOnce();
      if (!state.get().timer || published !== batchSize) {
        return;
      }
    }
  }

  async function drainOnce(): Promise<number> {
    if (state.get().draining) {
      return 0;
    }
    patch({ draining: true });
    try {
      await pruneIfDue(deps);
      return await publishBatch(deps);
    } catch (err) {
      opts.onError?.(err);
      return 0;
    } finally {
      await reportLagIfDue(deps);
      patch({ draining: false });
    }
  }

  return {
    start(): void {
      if (state.get().timer) {
        return;
      }
      const timer = setInterval(() => void drainUntilIdle(), opts.intervalMs ?? 200);
      patch({ timer });
      timer.unref?.();
    },

    async stop(): Promise<void> {
      const { timer } = state.get();
      if (timer) {
        clearInterval(timer);
        patch({ timer: undefined });
      }
      while (state.get().draining) {
        await new Promise((r) => setTimeout(r, 10));
      }
    },

    drainOnce,
  };
}
