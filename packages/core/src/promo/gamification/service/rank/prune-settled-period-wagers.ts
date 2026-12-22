import { foldAsync } from '@openora/core/server';
import { and, eq, lt } from 'drizzle-orm';
import { promoRankConfig, promoRankPeriodWager } from '../../schema/index.js';
import { RANK_PERIOD_KINDS } from './rank-period-kinds.js';
import type { RankPayoutDeps } from './rank.types.js';
import { SETTLED_COUNTER_AGE_MS } from './settled-counter-age-ms.js';

export async function pruneSettledPeriodWagers(deps: RankPayoutDeps): Promise<number> {
  const [config] = await deps.drizzle.db
    .select({ paidThrough: promoRankConfig.paidThrough })
    .from(promoRankConfig);
  return foldAsync(RANK_PERIOD_KINDS, {
    seed: 0,
    step: async (pruned, kind) => {
      const settled = config?.paidThrough[kind];
      if (settled === undefined) {
        return pruned;
      }
      const before = new Date(new Date(settled).getTime() - SETTLED_COUNTER_AGE_MS);
      const deleted = await deps.drizzle.db
        .delete(promoRankPeriodWager)
        .where(and(eq(promoRankPeriodWager.kind, kind), lt(promoRankPeriodWager.updatedAt, before)))
        .returning({ id: promoRankPeriodWager.id });
      return pruned + deleted.length;
    },
  });
}
