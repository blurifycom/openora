import { and, isNull, gt, asc, eq } from 'drizzle-orm';
import { promoStreakMilestoneGrant } from '../../schema/index.js';
import type { StreakPayoutDeps, StreakMilestoneReached } from './streak.types.js';
import { BATCH } from '../shared/batch.js';
import type { Uuid, PlayEligibilityPort } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { STREAK_CURRENCY } from '../../contract/index.js';

async function announceMilestone(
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

export async function announceReachedMilestones(
  deps: StreakPayoutDeps,
  announce: (reached: StreakMilestoneReached) => void,
): Promise<void> {
  if (!deps.eligibility) {
    return;
  }
  const eligibility = deps.eligibility;
  const pending = await deps.drizzle.db
    .select({ id: promoStreakMilestoneGrant.id })
    .from(promoStreakMilestoneGrant)
    .where(
      and(
        isNull(promoStreakMilestoneGrant.settledAt),
        isNull(promoStreakMilestoneGrant.announcedAt),
        gt(promoStreakMilestoneGrant.expiresAt, new Date()),
      ),
    )
    .orderBy(asc(promoStreakMilestoneGrant.reachedAt))
    .limit(BATCH);
  for (const { id } of pending) {
    const reached = await deps.drizzle.db
      .transaction((tx) => announceMilestone(deps, tx, id, eligibility))
      .catch((err: unknown) => {
        deps.logger.error({ err, milestoneGrantId: id }, 'streak milestone announcement failed');
        return null;
      });
    if (reached) {
      announce(reached);
    }
  }
}
