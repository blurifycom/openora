import type { Uuid } from '@openora/core/contracts';
import { uniqueConstraintName, type DrizzleTx } from '@openora/core/server';
import type { RankPeriodicRewardClaimResult } from '../../contract/index.js';
import type { RankRewardClaimDeps } from './rank.types.js';
import {
  RankRewardIdempotencyKeyReusedError,
  RankRewardNotFoundError,
  RankRewardAlreadyClaimedError,
  RankRewardClaimRestrictedError,
  RankRewardAccountBlockedError,
} from './rank.errors.js';
import { and, eq } from 'drizzle-orm';
import { promoRankPeriodicReward } from '../../schema/index.js';
import { payRankReward } from './pay-rank-reward.js';
import { toResult } from './rank.mappers.js';
import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';

async function assertMayClaimRankReward(deps: RankRewardClaimDeps, tx: DrizzleTx, userId: Uuid) {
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

async function settleRankRewardClaim(
  deps: RankRewardClaimDeps,
  tx: DrizzleTx,
  userId: Uuid,
  { rewardId, idempotencyKey }: { rewardId: Uuid; idempotencyKey: string },
): Promise<RankPeriodicRewardClaimResult> {
  const [earlier] = await tx
    .select()
    .from(promoRankPeriodicReward)
    .where(
      and(
        eq(promoRankPeriodicReward.userId, userId),
        eq(promoRankPeriodicReward.idempotencyKey, idempotencyKey),
      ),
    );
  if (earlier) {
    if (earlier.id !== rewardId) {
      throw new RankRewardIdempotencyKeyReusedError();
    }
    return toResult(earlier);
  }
  await assertMayClaimRankReward(deps, tx, userId);
  const [row] = await tx
    .select()
    .from(promoRankPeriodicReward)
    .where(
      and(eq(promoRankPeriodicReward.id, rewardId), eq(promoRankPeriodicReward.userId, userId)),
    )
    .for('update');
  if (!row) {
    throw new RankRewardNotFoundError(rewardId);
  }
  if (row.status !== 'claimable') {
    if (row.idempotencyKey === idempotencyKey) {
      return toResult(row);
    }
    throw new RankRewardAlreadyClaimedError();
  }
  await payRankReward(deps, tx, row, { idempotencyKey, outcome: 'claimed' });
  return toResult(row);
}

const IDEMPOTENCY_INDEX = 'promo_rank_periodic_reward_user_id_idempotency_key_idx';

export async function claimRankReward(
  deps: RankRewardClaimDeps,
  userId: Uuid,
  rewardId: Uuid,
  idempotencyKey: string,
): Promise<RankPeriodicRewardClaimResult> {
  try {
    return await deps.drizzle.db.transaction((tx) =>
      settleRankRewardClaim(deps, tx, userId, { rewardId, idempotencyKey }),
    );
  } catch (err) {
    if (uniqueConstraintName(err) === IDEMPOTENCY_INDEX) {
      throw new RankRewardIdempotencyKeyReusedError();
    }
    throw err;
  }
}
