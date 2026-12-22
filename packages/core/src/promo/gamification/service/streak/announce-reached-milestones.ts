import { and, isNull, gt, asc } from 'drizzle-orm';
import { promoStreakMilestoneGrant } from '../../schema/index.js';
import type { StreakPayoutDeps } from '../shared/deps.js';
import { announceMilestone } from './announce-milestone.js';
import { BATCH } from './batch.js';
import type { StreakMilestoneReached } from './streak.types.js';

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
