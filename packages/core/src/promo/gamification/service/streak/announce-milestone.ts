import { and, eq, isNull, gt } from 'drizzle-orm';
import type { Uuid, PlayEligibilityPort } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { STREAK_CURRENCY } from '../../contract/index.js';
import { promoStreakMilestoneGrant } from '../../schema/index.js';
import type { StreakPayoutDeps } from '../shared/deps.js';
import type { StreakMilestoneReached } from './streak.types.js';

export async function announceMilestone(
  deps: StreakPayoutDeps,
  tx: DrizzleTx,
  id: Uuid,
  eligibility: PlayEligibilityPort,
): Promise<StreakMilestoneReached | null> {
  const [row] = await tx
    .select({
      userId: promoStreakMilestoneGrant.userId,
      day: promoStreakMilestoneGrant.day,
      amount: promoStreakMilestoneGrant.amount,
    })
    .from(promoStreakMilestoneGrant)
    .where(
      and(
        eq(promoStreakMilestoneGrant.id, id),
        isNull(promoStreakMilestoneGrant.settledAt),
        isNull(promoStreakMilestoneGrant.announcedAt),
        gt(promoStreakMilestoneGrant.expiresAt, new Date()),
      ),
    )
    .for('update', { skipLocked: true });
  if (!row || row.amount === null) {
    return null;
  }
  const restricted = await eligibility.isRestricted(row.userId, tx);
  await tx
    .update(promoStreakMilestoneGrant)
    .set(
      restricted ? { settledAt: new Date(), outcome: 'restricted' } : { announcedAt: new Date() },
    )
    .where(eq(promoStreakMilestoneGrant.id, id));
  if (restricted) {
    await deps.audit.recordInTransaction(tx, {
      actorType: 'system',
      action: 'promo.streak.milestone.claimed',
      resourceType: 'promo_streak_milestone_grant',
      resourceId: id,
      before: { settledAt: null, outcome: null },
      after: { userId: row.userId, day: row.day, outcome: 'restricted' },
    });
  }
  return restricted
    ? null
    : { ...row, amount: row.amount, currency: STREAK_CURRENCY, grantId: null };
}
