import type { OutboxWriter, EventEnvelope } from '@openora/core/contracts';
import { eventOutbox } from './schema.js';
import type { DrizzleDb } from '../drizzle.js';

async function write(tx: unknown, envelope: EventEnvelope): Promise<void> {
  const db = tx as DrizzleDb;
  await db
    .insert(eventOutbox)
    .values({
      eventId: envelope.eventId,
      topic: envelope.topic,
      payload: envelope.payload as Record<string, unknown>,
      schemaVersion: envelope.schemaVersion,
      traceId: envelope.traceId ?? null,
      correlationId: envelope.correlationId ?? null,
      orderingKey: envelope.orderingKey ?? null,
      occurredAt: new Date(envelope.occurredAt),
    })
    .onConflictDoNothing();
}

export function createDrizzleOutboxWriter() {
  return {
    write,
  } satisfies OutboxWriter;
}

export type DrizzleOutboxWriter = ReturnType<typeof createDrizzleOutboxWriter>;
