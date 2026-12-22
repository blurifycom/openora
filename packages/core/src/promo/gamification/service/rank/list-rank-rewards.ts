import { and, eq, asc, ne, desc } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import {
  type RankPeriodicRewards,
  RANK_REWARDS_CLAIMABLE_LIMIT,
  RANK_REWARDS_RECENT_LIMIT,
} from '../../contract/index.js';
import { promoRankPeriodicReward } from '../../schema/index.js';
import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';
import type { RankRewardClaimDeps } from '../shared/deps.js';
import { toReward } from './rank.mappers.js';

export async function listRankRewards(
  deps: RankRewardClaimDeps,
  userId: Uuid,
): Promise<RankPeriodicRewards> {
  const db = deps.drizzle.db;
  const [claimable, recent] = await Promise.all([
    db
      .select()
      .from(promoRankPeriodicReward)
      .where(
        and(
          eq(promoRankPeriodicReward.userId, userId),
          eq(promoRankPeriodicReward.status, 'claimable'),
        ),
      )
      .orderBy(asc(promoRankPeriodicReward.createdAt), asc(promoRankPeriodicReward.id))
      .limit(RANK_REWARDS_CLAIMABLE_LIMIT),
    db
      .select()
      .from(promoRankPeriodicReward)
      .where(
        and(
          eq(promoRankPeriodicReward.userId, userId),
          ne(promoRankPeriodicReward.status, 'claimable'),
        ),
      )
      .orderBy(desc(promoRankPeriodicReward.settledAt), desc(promoRankPeriodicReward.id))
      .limit(RANK_REWARDS_RECENT_LIMIT),
  ]);
  return {
    claimable: claimable.map(toReward),
    recent: recent.map(toReward),
    claimBlockedBy: await cashClaimBlocker(db, deps.eligibility, userId, { lock: false }),
  };
}
