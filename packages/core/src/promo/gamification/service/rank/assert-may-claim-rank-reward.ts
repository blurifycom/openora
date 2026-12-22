import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';
import type { RankRewardClaimDeps } from '../shared/deps.js';
import { RankRewardClaimRestrictedError, RankRewardAccountBlockedError } from './rank.errors.js';

export async function assertMayClaimRankReward(
  deps: RankRewardClaimDeps,
  tx: DrizzleTx,
  userId: Uuid,
) {
  if (!deps.eligibility) {
    throw new Error('rank reward claim needs PLAY_ELIGIBILITY bound');
  }
  const blocker = await cashClaimBlocker(tx, deps.eligibility, userId, { lock: true });
  if (blocker === 'restricted') {
    throw new RankRewardClaimRestrictedError();
  }
  if (blocker === 'account_blocked') {
    throw new RankRewardAccountBlockedError();
  }
}
