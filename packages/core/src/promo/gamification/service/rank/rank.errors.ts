import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const RankLadderNotConfiguredError = makeNotFoundError('RankLadder', 'NOT_FOUND');

export const RankLadderMismatchError = createDomainError<[detail: string]>(
  { name: 'RankLadderMismatchError', code: 'BAD_REQUEST' },
  (detail) => `the tiers sent do not match the ladder: ${detail}`,
);

export const RankLadderInvalidError = createDomainError<[reason: string]>(
  { name: 'RankLadderInvalidError', code: 'BAD_REQUEST' },
  (reason) => `the ladder would be invalid: ${reason}`,
);

export const RankConfigNotSetError = makeNotFoundError('RankConfig', 'NOT_FOUND');

export const RankConfigInvalidError = createDomainError<[reason: string]>(
  { name: 'RankConfigInvalidError', code: 'BAD_REQUEST' },
  (reason) => `the rank config would be invalid: ${reason}`,
);

export const RankTierHeldError = makeConflictError(
  { name: 'RankTierHeldError', code: 'CONFLICT' },
  'a tier players already hold cannot be removed',
);

export const RankLadderCurrencyHeldError = makeConflictError(
  { name: 'RankLadderCurrencyHeldError', code: 'CONFLICT' },
  'the ladder currency cannot change once a player has wagered toward it',
);

export const RankTierKeyTakenError = makeConflictError(
  { name: 'RankTierKeyTakenError', code: 'CONFLICT' },
  'another tier already goes by that key',
);

export class GrantRefusedError extends Error {
  constructor(reason: string) {
    super(`grant refused: ${reason}`);
  }
}

export const RankRewardNotFoundError = makeNotFoundError('RankPeriodicReward', 'NOT_FOUND');

export const RankRewardAlreadyClaimedError = makeConflictError(
  { name: 'RankRewardAlreadyClaimedError', code: 'CONFLICT' },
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
  { name: 'RankRewardAccountBlockedError', code: 'FORBIDDEN' },
  'Rank rewards cannot be claimed on a suspended or closed account',
  { reason: 'account_blocked' },
);
