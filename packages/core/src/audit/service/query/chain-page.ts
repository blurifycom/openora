import { type SQL, and, eq, like, or, inArray, sql, gte, lte, asc, desc } from 'drizzle-orm';
import { likePrefix, type DrizzleDb, type DrizzleTx, serializeRow } from '@openora/core/server';
import type { AuditExportFilters } from '../../contract/index.js';
import { auditLog, type AuditLog } from '../../schema/index.js';

const AUDIT_SORT_COLS = {
  createdAt: auditLog.createdAt,
  action: auditLog.action,
  actorId: auditLog.actorId,
  actorType: auditLog.actorType,
  resourceType: auditLog.resourceType,
  resourceId: auditLog.resourceId,
} as const;

function startOfDayUtc(dateStr: string): Date {
  const d = new Date(dateStr);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0));
}

function endOfDayUtc(dateStr: string): Date {
  const d = new Date(dateStr);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
}

function buildWhere(filters: AuditExportFilters, extra?: SQL) {
  const {
    actorId,
    actorType,
    action,
    actionPrefix,
    resourceType,
    resourceId,
    q,
    fromDate,
    toDate,
  } = filters;

  const searchTerms = q?.split(/\s+/).filter(Boolean) ?? [];

  return and(
    actorId ? eq(auditLog.actorId, actorId) : undefined,
    actorType ? eq(auditLog.actorType, actorType as AuditLog['actorType']) : undefined,
    action ? eq(auditLog.action, action) : undefined,
    actionPrefix ? like(auditLog.action, likePrefix(actionPrefix)) : undefined,
    resourceType ? eq(auditLog.resourceType, resourceType) : undefined,
    resourceId ? eq(auditLog.resourceId, resourceId) : undefined,
    searchTerms.length > 0
      ? or(
          inArray(auditLog.actorId, searchTerms),
          inArray(auditLog.resourceId, searchTerms),
          inArray(sql`${auditLog.after}->>'userId'`, searchTerms),
        )
      : undefined,
    fromDate ? gte(auditLog.createdAt, startOfDayUtc(fromDate)) : undefined,
    toDate ? lte(auditLog.createdAt, endOfDayUtc(toDate)) : undefined,
    extra,
  );
}

export function chainPage(
  db: DrizzleDb | DrizzleTx,
  filters: AuditExportFilters,
  { offset, limit }: { offset: number; limit: number },
  extra?: SQL,
) {
  const dir = (filters.sortOrder ?? 'desc') === 'asc' ? asc : desc;
  return db
    .select()
    .from(auditLog)
    .where(buildWhere(filters, extra))
    .orderBy(dir(AUDIT_SORT_COLS[filters.sortBy ?? 'createdAt']), dir(auditLog.seq))
    .limit(limit)
    .offset(offset);
}

export async function chainCount(
  db: DrizzleDb | DrizzleTx,
  filters: AuditExportFilters,
  extra?: SQL,
) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(auditLog)
    .where(buildWhere(filters, extra));
  return row?.count ?? 0;
}

export const toDto = (row: AuditLog) => serializeRow(row, { dateFields: ['createdAt'] });
