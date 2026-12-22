import { type RankRewards, promoRankConfig } from '../../schema/index.js';
import type { RankPayoutDeps } from '../shared/deps.js';

export async function readRewardSettings<Kind extends keyof RankRewards>(
  deps: RankPayoutDeps,
  kind: Kind,
) {
  if (!deps.eligibility) {
    deps.logger.warn({ kind }, 'rank payout skipped - play eligibility not bound');
    return null;
  }
  const [config] = await deps.drizzle.db
    .select({
      rewards: promoRankConfig.rewards,
      anchors: promoRankConfig.payoutAnchors,
      paidThrough: promoRankConfig.paidThrough,
      payoutCurrency: promoRankConfig.payoutCurrency,
      payInPlayerCurrency: promoRankConfig.payInPlayerCurrency,
      periodicRequiresActivity: promoRankConfig.periodicRequiresActivity,
      periodicMinimumWager: promoRankConfig.periodicMinimumWager,
    })
    .from(promoRankConfig);
  const terms: RankRewards[Kind] = config?.rewards[kind];
  if (!config || !terms) {
    deps.logger.warn({ kind }, 'rank payout skipped - no terms configured for this reward');
    return null;
  }
  if (!deps.grants && !('payout' in terms && terms.payout === 'claim')) {
    deps.logger.warn({ kind }, 'rank payout skipped - bonus grants not bound');
    return null;
  }
  return {
    terms,
    anchors: config.anchors,
    paidThrough: config.paidThrough,
    payout: {
      currency: config.payoutCurrency,
      inPlayerCurrency: config.payInPlayerCurrency,
    },
    requiresActivity: config.periodicRequiresActivity,
    minimumWager: config.periodicMinimumWager,
  };
}
