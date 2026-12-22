import { createHash, randomUUID } from 'node:crypto';
import type { EventEnvelope } from '@openora/core/contracts';
import { type DrizzleTx, auditOutbox, noteAuditWrite } from '@openora/core/server';
import {
  type ShippableEntry,
  type OutboxEntry,
  type RecordInput,
  outboxEntry,
} from './outbox-entry.js';

export const MAX_ROWS_PER_INSERT = 1_000;

async function enqueue(
  txn: DrizzleTx,
  rows: readonly { eventId: ShippableEntry['eventId']; entry: OutboxEntry }[],
) {
  for (let start = 0; start < rows.length; start += MAX_ROWS_PER_INSERT) {
    await txn
      .insert(auditOutbox)
      .values(rows.slice(start, start + MAX_ROWS_PER_INSERT))
      .onConflictDoNothing({ target: auditOutbox.eventId });
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function auditEventId(eventId: EventEnvelope['eventId']): ShippableEntry['eventId'] {
  if (UUID_PATTERN.test(eventId)) {
    return eventId;
  }
  const hex = createHash('sha1').update(eventId).digest('hex');
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function enqueueOne(
  txn: DrizzleTx,
  input: RecordInput,
  eventId: ShippableEntry['eventId'],
  occurredAt?: EventEnvelope['occurredAt'],
): Promise<void> {
  await enqueue(txn, [{ eventId, entry: outboxEntry(input, occurredAt) }]);
  noteAuditWrite(input.actorId);
}

export function enqueueAuditInTransaction(txn: DrizzleTx, input: RecordInput): Promise<void> {
  return enqueueOne(txn, input, randomUUID());
}

export function enqueueEventAuditInTransaction(
  txn: DrizzleTx,
  input: RecordInput,
  { eventId, occurredAt }: Pick<EventEnvelope, 'eventId' | 'occurredAt'>,
): Promise<void> {
  return enqueueOne(txn, input, auditEventId(eventId), occurredAt);
}

export async function enqueueManyAuditInTransaction(
  txn: DrizzleTx,
  inputs: readonly RecordInput[],
): Promise<void> {
  await enqueue(
    txn,
    inputs.map((input) => ({ eventId: randomUUID(), entry: outboxEntry(input) })),
  );
  for (const { actorId } of inputs) {
    noteAuditWrite(actorId);
  }
}
