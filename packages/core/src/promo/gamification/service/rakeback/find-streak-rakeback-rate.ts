import { eq } from 'drizzle-orm';
import type { WagerTrackingArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoStreakConfig, promoPlayerStreak } from '../../schema/index.js';
import { countsToward } from '../shared/counts-toward.js';
import { type StreakRate } from '../shared/shared.types.js';
import { isStreakLive } from '../shared/is-streak-live.js';
import { activeRakebackRate } from '../shared/active-rakeback-rate.js';

export async function findStreakRakebackRate(
  tx: DrizzleTx,
  args: Pick<WagerTrackingArgs, 'userId' | 'context'>,
): Promise<StreakRate | null> {
  const [config] = await tx
    .select({
      enabled: promoStreakConfig.enabled,
      rakebackMilestones: promoStreakConfig.rakebackMilestones,
      eligibleProducts: promoStreakConfig.eligibleProducts,
    })
    .from(promoStreakConfig);
  if (
    !config?.enabled ||
    config.rakebackMilestones.length === 0 ||
    !countsToward(config.eligibleProducts, args.context.product)
  ) {
    return null;
  }
  const [streak] = await tx
    .select({
      current: promoPlayerStreak.current,
      lastQualifyingDay: promoPlayerStreak.lastQualifyingDay,
    })
    .from(promoPlayerStreak)
    .where(eq(promoPlayerStreak.userId, args.userId));
  if (!streak || !isStreakLive(streak.lastQualifyingDay, new Date())) {
    return null;
  }
  return activeRakebackRate(config.rakebackMilestones, streak.current);
}
