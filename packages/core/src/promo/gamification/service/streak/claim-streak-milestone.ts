import type { Uuid } from '@openora/core/contracts';
import type { StreakPayoutDeps, StreakClaimOutcome } from './streak.types.js';
import { StreakMilestoneNotClaimableError } from './streak.errors.js';
import { and, eq, isNull, gt } from 'drizzle-orm';
import { type DrizzleTx, moneyScaleBy } from '@openora/core/server';
import { type StreakClaimResult, STREAK_CURRENCY } from '../../contract/index.js';
import { promoStreakMilestoneGrant } from '../../schema/index.js';
import { priceForPayout } from '../shared/price-for-payout.js';
import type { BonusGranted } from '../shared/shared.types.js';

async function grantStreakReward(
  deps: StreakPayoutDeps,
  tx: DrizzleTx,
  {
    userId,
    reward,
    sourceRef,
  }: {
    userId: Uuid;
    reward: {
      amount: string;
      rolloverMultiplier: string;
      claimExpiryDays: number;
      maxBet: string | null;
    };
    sourceRef: string;
  },
): Promise<BonusGranted> {
  if (!deps.grants) {
    throw new Error('BONUS_GRANTS is not bound');
  }
  const currency = (await deps.walletReader.getBalances(userId, tx)).activeCurrency;
  const { amount } = await priceForPayout(tx, deps.rates, reward.amount, STREAK_CURRENCY, currency);
  const maxBet =
    reward.maxBet === null
      ? null
      : (await priceForPayout(tx, deps.rates, reward.maxBet, STREAK_CURRENCY, currency)).amount;
  const outcome = await deps.grants.grant(tx, {
    userId,
    currency,
    amount,
    source: 'streak',
    sourceRef,
    actor: { type: 'system' },
    terms: {
      wageringMultiplier: reward.rolloverMultiplier,
      expiryDays: reward.claimExpiryDays,
      ...(maxBet === null ? {} : { maxBet }),
    },
  });
  if (!outcome.ok) {
    throw new Error(`grant refused: ${outcome.reason}`);
  }
  if (!outcome.created) {
    throw new Error(`streak bonus ${sourceRef} was already granted`);
  }
  return {
    userId,
    grantId: outcome.grantId,
    currency,
    grantedAmount: amount,
    wageringRequired: moneyScaleBy(amount, reward.rolloverMultiplier),
    source: 'streak',
    offerId: null,
  };
}

async function settleStreakClaim(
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

export async function claimStreakMilestone(
  deps: StreakPayoutDeps,
  userId: Uuid,
  milestoneGrantId: Uuid,
): Promise<StreakClaimOutcome> {
  if (!deps.grants || !deps.eligibility) {
    throw new Error('streak claim needs BONUS_GRANTS and PLAY_ELIGIBILITY bound');
  }
  return deps.drizzle.db.transaction(async (tx) => {
    const settled = await settleStreakClaim(deps, tx, userId, milestoneGrantId);
    if (!settled) {
      throw new StreakMilestoneNotClaimableError(milestoneGrantId);
    }
    for (const grant of settled.granted) {
      await deps.events.emitInTransaction(tx, 'promo.bonus.granted', grant);
    }
    return settled;
  });
}
