import type { Uuid } from '@openora/core/contracts';
import { uniqueConstraintName } from '@openora/core/server';
import type { RankPeriodicRewardClaimResult } from '../../contract/index.js';
import type { RankRewardClaimDeps } from '../shared/deps.js';
import { RankRewardIdempotencyKeyReusedError } from './rank.errors.js';
import { settleRankRewardClaim } from './settle-rank-reward-claim.js';

const IDEMPOTENCY_INDEX = 'promo_rank_periodic_reward_user_id_idempotency_key_idx';

export async function claimRankReward(
  deps: RankRewardClaimDeps,
  userId: Uuid,
  rewardId: Uuid,
  idempotencyKey: string,
): Promise<RankPeriodicRewardClaimResult> {
  try {
    return await deps.drizzle.db.transaction((tx) =>
      settleRankRewardClaim(deps, tx, userId, rewardId, idempotencyKey),
    );
  } catch (err) {
    if (uniqueConstraintName(err) === IDEMPOTENCY_INDEX) {
      throw new RankRewardIdempotencyKeyReusedError();
    }
    throw err;
  }
}
