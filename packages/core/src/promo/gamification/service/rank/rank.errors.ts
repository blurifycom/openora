import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const RankLadderNotConfiguredError = makeNotFoundError('RankLadder');

export const RankLadderMismatchError = createDomainError<[detail: string]>(
  'RankLadderMismatchError',
  (detail) => `the tiers sent do not match the ladder: ${detail}`,
);

export const RankLadderInvalidError = createDomainError<[reason: string]>(
  'RankLadderInvalidError',
  (reason) => `the ladder would be invalid: ${reason}`,
);

export const RankConfigNotSetError = makeNotFoundError('RankConfig');

export const RankConfigInvalidError = createDomainError<[reason: string]>(
  'RankConfigInvalidError',
  (reason) => `the rank config would be invalid: ${reason}`,
);

export const RankTierHeldError = makeConflictError(
  'RankTierHeldError',
  'a tier players already hold cannot be removed',
);

export const RankLadderCurrencyHeldError = makeConflictError(
  'RankLadderCurrencyHeldError',
  'the ladder currency cannot change once a player has wagered toward it',
);

export const RankTierKeyTakenError = makeConflictError(
  'RankTierKeyTakenError',
  'another tier already goes by that key',
);

export class GrantRefusedError extends Error {
  constructor(reason: string) {
    super(`grant refused: ${reason}`);
  }
}

export const RankRewardNotFoundError = makeNotFoundError('RankPeriodicReward');

export const RankRewardAlreadyClaimedError = makeConflictError(
  'RankRewardAlreadyClaimedError',
  'This reward has already been paid',
  { reason: 'already_claimed' },
);

export const RankRewardIdempotencyKeyReusedError = makeConflictError(
  'RankRewardIdempotencyKeyReusedError',
  'This idempotency key already claimed another reward',
  { reason: 'idempotency_key_reused' },
);

export const RankRewardClaimRestrictedError = makeConflictError(
  'RankRewardClaimRestrictedError',
  'Rank rewards cannot be claimed while a responsible-gambling block is active',
  { reason: 'restricted' },
);

export const RankRewardAccountBlockedError = makeConflictError(
  'RankRewardAccountBlockedError',
  'Rank rewards cannot be claimed on a suspended or closed account',
  { reason: 'account_blocked' },
);
