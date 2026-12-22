import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { promoRankPeriodicReward } from '../../schema/index.js';
import { filterDueForAutoPayout } from '../shared/filter-due-for-auto-payout.js';
import type { RankRewardClaimDeps } from './rank.types.js';

export async function findRankRewardsDueForAutoPayout(deps: RankRewardClaimDeps): Promise<Uuid[]> {
  const owed = await deps.drizzle.db
    .selectDistinct({ userId: promoRankPeriodicReward.userId })
    .from(promoRankPeriodicReward)
    .where(eq(promoRankPeriodicReward.status, 'claimable'));
  return filterDueForAutoPayout(
    deps,
    owed.map((row) => row.userId),
  );
}
