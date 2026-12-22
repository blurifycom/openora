import { asc, desc, type SQL, eq, gte, lte, and, sql } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListRgFlagsInput, RgFlagListItem } from '../../contract/index.js';
import { rgFlag } from '../../schema/index.js';
import type { RgMonitorDeps } from './deps.js';

export async function listRgFlags(deps: RgMonitorDeps, filters: ListRgFlagsInput) {
  const db = deps.drizzle.db;
  const { page, limit, flagType, limitType, status, fromDate, toDate, sortBy, sortOrder } = filters;
  const offset = pageToOffset(page, limit);
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const RG_SORT_COLS = {
    flaggedAt: rgFlag.flaggedAt,
    limitType: rgFlag.limitType,
    flagType: rgFlag.flagType,
    status: rgFlag.status,
    clearedAt: rgFlag.clearedAt,
    userId: rgFlag.userId,
  } as const;

  const conditions: SQL[] = [];
  if (flagType) {
    conditions.push(eq(rgFlag.flagType, flagType));
  }
  if (limitType) {
    conditions.push(eq(rgFlag.limitType, limitType));
  }
  if (status) {
    conditions.push(eq(rgFlag.status, status));
  }
  if (fromDate) {
    conditions.push(gte(rgFlag.flaggedAt, new Date(fromDate)));
  }
  if (toDate) {
    conditions.push(lte(rgFlag.flaggedAt, new Date(toDate)));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const [rows, countResult] = await Promise.all([
    db
      .select()
      .from(rgFlag)
      .where(where)
      .orderBy(dir(RG_SORT_COLS[sortBy ?? 'flaggedAt']), desc(rgFlag.id))
      .limit(limit)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(rgFlag)
      .where(where),
  ]);

  const summaries = deps.directory
    ? await deps.directory.lookupPlayers(rows.map((r) => r.userId))
    : [];
  const byId = new Map(summaries.map((s) => [s.userId, s]));

  const items: RgFlagListItem[] = rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    username: byId.get(r.userId)?.username ?? null,
    email: byId.get(r.userId)?.email ?? null,
    flagType: r.flagType,
    limitType: r.limitType,
    detail: r.detail,
    status: r.status,
    flaggedAt: r.flaggedAt.toISOString(),
    clearedAt: r.clearedAt ? r.clearedAt.toISOString() : null,
  }));

  return { items, total: countResult[0]?.count ?? 0, page, limit };
}
