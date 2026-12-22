import { inArray } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { auditLog, type AuditLog } from '../../schema/index.js';

export async function chainedEventIds(
  tx: DrizzleTx,
  eventIds: readonly string[],
): Promise<ReadonlySet<AuditLog['eventId']>> {
  if (eventIds.length === 0) {
    return new Set();
  }
  const rows = await tx
    .select({ eventId: auditLog.eventId })
    .from(auditLog)
    .where(inArray(auditLog.eventId, [...eventIds]));
  return new Set(rows.map(({ eventId }) => eventId));
}
