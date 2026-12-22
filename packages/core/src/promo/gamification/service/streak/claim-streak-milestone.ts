import type { Uuid } from '@openora/core/contracts';
import type { StreakPayoutDeps } from '../shared/deps.js';
import { settleStreakClaim } from './settle-streak-claim.js';
import { StreakMilestoneNotClaimableError } from './streak.errors.js';
import type { StreakClaimOutcome } from './streak.types.js';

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
