import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const RakebackNothingToClaimError = makeConflictError(
  'RakebackNothingToClaimError',
  'There is no unclaimed rakeback',
  { reason: 'nothing_to_claim' },
);

export const RakebackBelowMinimumError = makeConflictError(
  'RakebackBelowMinimumError',
  'Unclaimed rakeback is below the claim minimum',
  { reason: 'below_minimum' },
);

export const RakebackClaimRestrictedError = makeConflictError(
  'RakebackClaimRestrictedError',
  'Rakeback cannot be claimed while a responsible-gambling block is active',
  { reason: 'restricted' },
);

export const RakebackAccountBlockedError = makeConflictError(
  'RakebackAccountBlockedError',
  'Rakeback cannot be claimed on a suspended or closed account',
  { reason: 'account_blocked' },
);

export const RakebackClaimConflictError = makeConflictError(
  'RakebackClaimConflictError',
  'Unclaimed rakeback changed during the claim - retry',
  { reason: 'claim_conflict' },
);

export const RakebackAccrualNotFoundError = makeNotFoundError('RakebackAccrual');

export const RakebackAccrualNotVoidableError = makeConflictError(
  'RakebackAccrualNotVoidableError',
  'Only accrued rakeback can be voided',
);
