import { and, eq, asc } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { promoRankPeriodicReward } from '../../schema/index.js';
import { isDueForAutoPayoutLocked } from '../shared/is-due-for-auto-payout-locked.js';
import type { RankRewardClaimDeps } from '../shared/deps.js';
import { payRankReward } from './pay-rank-reward.js';
import type { Claimed } from './rank.types.js';

export async function autoPayRankRewards(
  deps: RankRewardClaimDeps,
  userId: Uuid,
): Promise<Claimed[]> {
  return deps.drizzle.db.transaction(async (tx) => {
    if (!(await isDueForAutoPayoutLocked(tx, deps.eligibility, deps.exclusions, userId))) {
      return [];
    }
    const rows = await tx
      .select()
      .from(promoRankPeriodicReward)
      .where(
        and(
          eq(promoRankPeriodicReward.userId, userId),
          eq(promoRankPeriodicReward.status, 'claimable'),
        ),
      )
      .orderBy(asc(promoRankPeriodicReward.id))
      .for('update');
    const paid: Claimed[] = [];
    for (const row of rows) {
      paid.push(await payRankReward(deps, tx, row, null, 'auto_paid'));
    }
    return paid;
  });
}
