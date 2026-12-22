import * as z from 'zod';
import type { AuditWritePort, EventEnvelope } from '@openora/core/contracts';
import { getCurrentCorrelationId } from '@openora/core/server';
import {
  type AuditSnapshot,
  AuditActorTypeSchema,
  AuditSnapshotSchema,
} from '../../contract/index.js';

export type RecordInput = Omit<Parameters<AuditWritePort['record']>[0], 'before' | 'after'> & {
  before?: AuditSnapshot;
  after?: AuditSnapshot;
};

export const OutboxEntrySchema = z.object({
  actorId: z.string().nullish(),
  actorType: AuditActorTypeSchema,
  action: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: z.string().nullish(),
  before: AuditSnapshotSchema.optional(),
  after: AuditSnapshotSchema.optional(),
  ip: z.string().nullish(),
  userAgent: z.string().nullish(),
  correlationId: z.string().nullable(),
  result: z.string().nullish(),
  createdAt: z.iso.datetime().refine((at) => !at.startsWith('0000'), 'year 0 cannot be stored'),
});

export type OutboxEntry = z.infer<typeof OutboxEntrySchema>;

export type ShippableEntry = { eventId: string; entry: unknown };

export function outboxEntry(
  input: RecordInput,
  occurredAt?: EventEnvelope['occurredAt'],
): OutboxEntry {
  const correlationId =
    input.correlationId === undefined ? (getCurrentCorrelationId() ?? null) : input.correlationId;
  const createdAt = (occurredAt === undefined ? new Date() : new Date(occurredAt)).toISOString();
  return OutboxEntrySchema.parse({ ...input, correlationId, createdAt });
}
