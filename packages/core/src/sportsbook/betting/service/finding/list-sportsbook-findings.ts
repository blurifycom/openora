import { eq, and, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListSportsbookFindingsInput } from '../../contract/index.js';
import { sportsbookReconciliationFinding, sportsbookBet } from '../../schema/index.js';
import { toFinding } from './finding.mappers.js';
import type { FindingDeps } from './finding.types.js';

export async function listSportsbookFindings(
  deps: FindingDeps,
  { page, limit, status, kind, userId }: ListSportsbookFindingsInput,
) {
  const where = and(
    status ? eq(sportsbookReconciliationFinding.status, status) : undefined,
    kind ? eq(sportsbookReconciliationFinding.kind, kind) : undefined,
    userId ? eq(sportsbookReconciliationFinding.userId, userId) : undefined,
  );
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
