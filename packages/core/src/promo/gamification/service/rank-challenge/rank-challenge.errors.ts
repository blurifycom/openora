import { createDomainError } from '@openora/core/server';
import {
  RankChallengeLadderErrorReasonSchema,
  type RankChallengeLadderTierClaimedData,
} from '../../contract/index.js';

export const RankChallengeLadderCurrencyHeldError = createDomainError(
  { name: 'RankChallengeLadderCurrencyHeldError', code: 'CONFLICT' },
  () => 'the ladder currency cannot change once a tier is claimed',
  { reason: RankChallengeLadderErrorReasonSchema.enum.currency_held },
);

export const RankChallengeLadderVersionConflictError = createDomainError(
  { name: 'RankChallengeLadderVersionConflictError', code: 'CONFLICT' },
  () => 'the ladder changed since it was loaded; reload it and apply the edit again',
  { reason: RankChallengeLadderErrorReasonSchema.enum.stale_version },
);

export const RankChallengeLadderTierClaimedError = createDomainError<
  [tierKeys: string[]],
  RankChallengeLadderTierClaimedData
>(
  { name: 'RankChallengeLadderTierClaimedError', code: 'CONFLICT' },
  (tierKeys) => `a claimed tier cannot be removed from the ladder: ${tierKeys.join(', ')}`,
  (tierKeys) => ({ reason: RankChallengeLadderErrorReasonSchema.enum.tier_claimed, tierKeys }),
);
