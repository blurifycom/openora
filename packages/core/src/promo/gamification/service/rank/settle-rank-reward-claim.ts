import { and, eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RankPeriodicRewardClaimResult } from '../../contract/index.js';
import { promoRankPeriodicReward } from '../../schema/index.js';
import type { RankRewardClaimDeps } from '../shared/deps.js';
import { assertMayClaimRankReward } from './assert-may-claim-rank-reward.js';
import { payRankReward } from './pay-rank-reward.js';
import {
  RankRewardIdempotencyKeyReusedError,
  RankRewardNotFoundError,
  RankRewardAlreadyClaimedError,
} from './rank.errors.js';
import { toResult } from './rank.mappers.js';

export async function settleRankRewardClaim(
  deps: RankRewardClaimDeps,
  tx: DrizzleTx,
  userId: Uuid,
  rewardId: Uuid,
  idempotencyKey: string,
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
  await payRankReward(deps, tx, row, idempotencyKey, 'claimed');
  return toResult(row);
}
