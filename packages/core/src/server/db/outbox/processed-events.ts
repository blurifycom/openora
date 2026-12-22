import { and, eq } from 'drizzle-orm';
import type { ProcessedEventLog } from '../../kernel/event-bus.js';
import { processedEvents } from './schema.js';
import type { DrizzleDb } from '../drizzle.js';

type DrizzleProcessedEventLogDeps = {
  db: DrizzleDb;
};

async function has(
  deps: DrizzleProcessedEventLogDeps,
  eventId: string,
  consumer: string,
): Promise<boolean> {
  const [row] = await deps.db
    .select({ eventId: processedEvents.eventId })
    .from(processedEvents)
    .where(and(eq(processedEvents.eventId, eventId), eq(processedEvents.consumer, consumer)))
    .limit(1);
  return row !== undefined;
}

async function record(
  deps: DrizzleProcessedEventLogDeps,
  eventId: string,
  consumer: string,
): Promise<void> {
  await deps.db.insert(processedEvents).values({ eventId, consumer }).onConflictDoNothing();
}

export function createDrizzleProcessedEventLog(deps: DrizzleProcessedEventLogDeps) {
  return {
    has: (eventId: string, consumer: string) => has(deps, eventId, consumer),
    record: (eventId: string, consumer: string) => record(deps, eventId, consumer),
  } satisfies ProcessedEventLog;
}

export type DrizzleProcessedEventLog = ReturnType<typeof createDrizzleProcessedEventLog>;
