import type { RankPeriodicRewardTerms } from '../../contract/index.js';

export const isClaimMode = (terms: RankPeriodicRewardTerms): terms is { payout: 'claim' } =>
  terms.payout === 'claim';
