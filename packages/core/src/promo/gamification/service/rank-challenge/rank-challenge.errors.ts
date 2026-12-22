import { createDomainError } from '@openora/core/server';
import {
  RankChallengeLadderErrorReasonSchema,
  type RankChallengeLadderTierClaimedData,
} from '../../contract/index.js';

export const RankChallengeLadderCurrencyHeldError = createDomainError(
  'RankChallengeLadderCurrencyHeldError',
  () => 'the ladder currency cannot change once a tier is claimed',
  { reason: RankChallengeLadderErrorReasonSchema.enum.currency_held },
);

export const RankChallengeLadderVersionConflictError = createDomainError(
  'RankChallengeLadderVersionConflictError',
  () => 'the ladder changed since it was loaded; reload it and apply the edit again',
  { reason: RankChallengeLadderErrorReasonSchema.enum.stale_version },
);

export class RankChallengeLadderTierClaimedError extends Error {
  readonly data: RankChallengeLadderTierClaimedData;
  constructor(tierKeys: string[]) {
    super(`a claimed tier cannot be removed from the ladder: ${tierKeys.join(', ')}`);
    this.name = 'RankChallengeLadderTierClaimedError';
    this.data = { reason: RankChallengeLadderErrorReasonSchema.enum.tier_claimed, tierKeys };
  }
}
