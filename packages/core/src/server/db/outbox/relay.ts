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
import { chunk } from '../query-helpers.js';

const CLAIM_LEASE_MS = 30_000;
const PRUNE_INTERVAL_MS = HOUR_MS;
const PROCESSED_EVENTS_RETENTION_MS = EVENT_RETENTION_MS + DAY_MS;
const PUBLISH_BUDGET_MS = CLAIM_LEASE_MS / 2;
const MAX_PUBLISHES_IN_FLIGHT = 25;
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

async function publishRow({ broker, opts }: RelayDeps, row: EventOutboxRow): Promise<boolean> {
  try {
    await broker.publish(toEnvelope(row));
    return true;
  } catch (err) {
    opts.onError?.(err);
    return false;
  }
}

async function publishTogether(deps: RelayDeps, rows: EventOutboxRow[]): Promise<PublishOutcome> {
  const sent = await Promise.all(rows.map((row) => publishRow(deps, row)));
  const eventIdsWhere = (wanted: boolean) =>
    rows.filter((_row, index) => sent[index] === wanted).map(({ eventId }) => eventId);
  return { published: eventIdsWhere(true), unsent: eventIdsWhere(false) };
}

function publishWithinBudget(deps: RelayDeps, batch: EventOutboxRow[]): Promise<PublishOutcome> {
  const deadline = Date.now() + PUBLISH_BUDGET_MS;
  const inFlight = deps.broker.publishesInCallOrder ? MAX_PUBLISHES_IN_FLIGHT : 1;
  return foldAsync(chunk(batch, inFlight), {
    seed: { published: [], unsent: [] } as PublishOutcome,
    step: async (outcome, rows) => {
      const { published, unsent } =
        Date.now() > deadline
          ? { published: [], unsent: rows.map(({ eventId }) => eventId) }
          : await publishTogether(deps, rows);
      return {
        published: [...outcome.published, ...published],
        unsent: [...outcome.unsent, ...unsent],
      };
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
  const { published, unsent } = await publishWithinBudget(deps, batch);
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
