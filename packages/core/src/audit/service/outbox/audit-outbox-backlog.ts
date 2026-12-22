import { sql } from 'drizzle-orm';
import type { DrizzleDb } from '@openora/core/server';

export async function auditOutboxBacklog(db: DrizzleDb): Promise<{
  pending: number;
  oldestPendingAgeMs: number | null;
  rejected: number;
}> {
  const { rows } = await db.execute<{
    pending: number;
    oldest_pending_age_ms: number | null;
    rejected: number;
  }>(
    sql`SELECT count(*)::int AS pending,
               (extract(epoch FROM now() - min(created_at)) * 1000)::float8 AS oldest_pending_age_ms,
               (SELECT count(*)::int FROM audit_outbox_rejected) AS rejected
          FROM audit_outbox`,
  );
  const [row] = rows;
  return {
    pending: row?.pending ?? 0,
    oldestPendingAgeMs: row?.oldest_pending_age_ms ?? null,
    rejected: row?.rejected ?? 0,
  };
}
