import { type SQL, eq, and, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListSportsbookFindingsInput } from '../../contract/index.js';
import { sportsbookReconciliationFinding, sportsbookBet } from '../../schema/index.js';
import { toFinding } from './finding.mappers.js';
import type { FindingDeps } from './finding.types.js';

export async function listSportsbookFindings(
  deps: FindingDeps,
  { page, limit, status, kind, userId }: ListSportsbookFindingsInput,
) {
  const filters: SQL[] = [];
  if (status) {
    filters.push(eq(sportsbookReconciliationFinding.status, status));
  }
  if (kind) {
    filters.push(eq(sportsbookReconciliationFinding.kind, kind));
  }
  if (userId) {
    filters.push(eq(sportsbookReconciliationFinding.userId, userId));
  }
  const where = filters.length > 0 ? and(...filters) : undefined;
  const [rows, [{ total }]] = await Promise.all([
    deps.drizzle.db
      .select({ finding: sportsbookReconciliationFinding, currency: sportsbookBet.currency })
      .from(sportsbookReconciliationFinding)
      .leftJoin(sportsbookBet, eq(sportsbookBet.id, sportsbookReconciliationFinding.betId))
      .where(where)
      .orderBy(
        desc(sportsbookReconciliationFinding.createdAt),
        desc(sportsbookReconciliationFinding.id),
      )
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ total: count() }).from(sportsbookReconciliationFinding).where(where),
  ]);
  return {
    items: rows.map((r) => toFinding(r.finding, r.currency)),
    total: Number(total),
    page,
    limit,
  };
}
