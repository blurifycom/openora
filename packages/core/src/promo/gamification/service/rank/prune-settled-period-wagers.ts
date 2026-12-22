import { and, eq, lt } from 'drizzle-orm';
import { promoRankConfig, promoRankPeriodWager } from '../../schema/index.js';
import { RANK_PERIOD_KINDS } from './rank-period-kinds.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { SETTLED_COUNTER_AGE_MS } from './settled-counter-age-ms.js';

export async function pruneSettledPeriodWagers(deps: RankPayoutDeps): Promise<number> {
  const [config] = await deps.drizzle.db
    .select({ paidThrough: promoRankConfig.paidThrough })
    .from(promoRankConfig);
  let pruned = 0;
  for (const kind of RANK_PERIOD_KINDS) {
    const settled = config?.paidThrough[kind];
    if (settled === undefined) {
      continue;
    }
    const before = new Date(new Date(settled).getTime() - SETTLED_COUNTER_AGE_MS);
    const deleted = await deps.drizzle.db
      .delete(promoRankPeriodWager)
      .where(and(eq(promoRankPeriodWager.kind, kind), lt(promoRankPeriodWager.updatedAt, before)))
      .returning({ id: promoRankPeriodWager.id });
    pruned += deleted.length;
  }
  return pruned;
}
