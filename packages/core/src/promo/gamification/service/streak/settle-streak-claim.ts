import { and, eq, isNull, gt } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { StreakClaimResult } from '../../contract/index.js';
import { promoStreakMilestoneGrant } from '../../schema/index.js';
import type { StreakPayoutDeps } from '../shared/deps.js';
import { grantStreakReward } from './grant-streak-reward.js';
import type { StreakClaimOutcome } from './streak.types.js';

export async function settleStreakClaim(
  deps: StreakPayoutDeps,
  tx: DrizzleTx,
  userId: Uuid,
  id: Uuid,
): Promise<StreakClaimOutcome | null> {
  const [row] = await tx
    .select({
      day: promoStreakMilestoneGrant.day,
      reachedAt: promoStreakMilestoneGrant.reachedAt,
      amount: promoStreakMilestoneGrant.amount,
      rolloverMultiplier: promoStreakMilestoneGrant.rolloverMultiplier,
      claimExpiryDays: promoStreakMilestoneGrant.claimExpiryDays,
      maxBet: promoStreakMilestoneGrant.maxBet,
    })
    .from(promoStreakMilestoneGrant)
    .where(
      and(
        eq(promoStreakMilestoneGrant.id, id),
        eq(promoStreakMilestoneGrant.userId, userId),
        isNull(promoStreakMilestoneGrant.settledAt),
        gt(promoStreakMilestoneGrant.expiresAt, new Date()),
      ),
    )
    .for('update', { skipLocked: true });
  if (
    !row ||
    row.amount === null ||
    row.rolloverMultiplier === null ||
    row.claimExpiryDays === null
  ) {
    return null;
  }
  const reward = {
    amount: row.amount,
    rolloverMultiplier: row.rolloverMultiplier,
    claimExpiryDays: row.claimExpiryDays,
    maxBet: row.maxBet,
  };
  const settle = async (outcome: StreakClaimResult['outcome'], grantIds: Uuid[]) => {
    await tx
      .update(promoStreakMilestoneGrant)
      .set({ settledAt: new Date(), outcome })
      .where(eq(promoStreakMilestoneGrant.id, id));
    await deps.audit.recordInTransaction(tx, {
      actorType: 'player',
      actorId: userId,
      action: 'promo.streak.milestone.claimed',
      resourceType: 'promo_streak_milestone_grant',
      resourceId: id,
      before: { settledAt: null, outcome: null },
      after: {
        userId,
        day: row.day,
        reachedAt: row.reachedAt.toISOString(),
        outcome,
        grantIds,
        ...reward,
      },
    });
  };

  if ((await deps.eligibility?.isRestricted(userId, tx)) ?? true) {
    await settle('restricted', []);
    return { outcome: 'restricted', granted: [] };
  }
  const granted = await grantStreakReward(deps, tx, {
    userId,
    reward,
    sourceRef: `streak-milestone:${id}:${row.reachedAt.getTime()}:0`,
  });
  await settle('granted', [granted.grantId]);
  return { outcome: 'granted', granted: [granted] };
}
