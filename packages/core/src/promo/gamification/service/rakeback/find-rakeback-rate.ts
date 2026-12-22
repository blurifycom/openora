import { eq } from 'drizzle-orm';
import type { WagerTrackingArgs } from '@openora/core/contracts';
import { type DrizzleTx, MONEY_ZERO } from '@openora/core/server';
import { promoPlayerRank, promoRankConfig, promoRankTier } from '../../schema/index.js';
import { countsToward } from '../shared/counts-toward.js';
import type { RakebackDeps } from '../shared/deps.js';
import { findStreakRakebackRate } from './find-streak-rakeback-rate.js';
import type { RakebackRate } from './rakeback.types.js';
import { upliftWithinEdge } from './uplift-within-edge.js';

export async function findRakebackRate(
  deps: RakebackDeps,
  tx: DrizzleTx,
  args: Pick<WagerTrackingArgs, 'userId' | 'context'>,
): Promise<RakebackRate | null> {
  const [rank] = await tx
    .select({ tierId: promoPlayerRank.tierId })
    .from(promoPlayerRank)
    .where(eq(promoPlayerRank.userId, args.userId));
  const streak = await findStreakRakebackRate(tx, args);
  if (!rank?.tierId) {
    return streak ? { mode: 'unranked', ratePercent: streak.unrankedRatePercent } : null;
  }
  const [config] = await tx
    .select({
      eligibleProducts: promoRankConfig.eligibleProducts,
      rakebackEligibleProducts: promoRankConfig.rakebackEligibleProducts,
    })
    .from(promoRankConfig);
  if (
    !config ||
    !countsToward(config.eligibleProducts, args.context.product) ||
    !countsToward(config.rakebackEligibleProducts, args.context.product)
  ) {
    return null;
  }
  const [tier] = await tx
    .select({
      rakebackPercent: promoRankTier.rakebackPercent,
      dailyBonusPercent: promoRankTier.dailyBonusPercent,
      weeklyBonusPercent: promoRankTier.weeklyBonusPercent,
      monthlyBonusPercent: promoRankTier.monthlyBonusPercent,
    })
    .from(promoRankTier)
    .where(eq(promoRankTier.id, rank.tierId));
  if (!tier) {
    return null;
  }
  const uplift = streak?.rankedUpliftPercent ?? MONEY_ZERO;
  return {
    mode: 'ranked',
    ratePercent: tier.rakebackPercent,
    upliftPercent:
      deps.settings.basis === 'margin'
        ? upliftWithinEdge(tier, uplift, deps.periodicBasis)
        : uplift,
  };
}
