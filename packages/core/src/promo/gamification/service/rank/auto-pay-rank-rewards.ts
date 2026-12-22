import { mapConcurrent } from '@openora/core/server';
import { and, eq, asc } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { promoRankPeriodicReward } from '../../schema/index.js';
import { isDueForAutoPayoutLocked } from '../shared/is-due-for-auto-payout-locked.js';
import type { RankRewardClaimDeps, Claimed } from './rank.types.js';
import { payRankReward } from './pay-rank-reward.js';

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
    return mapConcurrent(rows, 1, (row) =>
      payRankReward(deps, tx, row, { idempotencyKey: null, outcome: 'auto_paid' }),
    );
  });
}
