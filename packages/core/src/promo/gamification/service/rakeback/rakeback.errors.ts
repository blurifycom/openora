import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const RakebackNothingToClaimError = makeConflictError(
  { name: 'RakebackNothingToClaimError', code: 'CONFLICT' },
  'There is no unclaimed rakeback',
  { reason: 'nothing_to_claim' },
);

export const RakebackBelowMinimumError = makeConflictError(
  { name: 'RakebackBelowMinimumError', code: 'CONFLICT' },
  'Unclaimed rakeback is below the claim minimum',
  { reason: 'below_minimum' },
);

export const RakebackClaimRestrictedError = makeConflictError(
  'RakebackClaimRestrictedError',
  'Rakeback cannot be claimed while a responsible-gambling block is active',
  { reason: 'restricted' },
);

export const RakebackAccountBlockedError = makeConflictError(
  { name: 'RakebackAccountBlockedError', code: 'FORBIDDEN' },
  'Rakeback cannot be claimed on a suspended or closed account',
  { reason: 'account_blocked' },
);

export const RakebackClaimConflictError = makeConflictError(
  { name: 'RakebackClaimConflictError', code: 'CONFLICT' },
  'Unclaimed rakeback changed during the claim - retry',
  { reason: 'claim_conflict' },
);

export const RakebackAccrualNotFoundError = makeNotFoundError('RakebackAccrual', 'NOT_FOUND');

export const RakebackAccrualNotVoidableError = makeConflictError(
  { name: 'RakebackAccrualNotVoidableError', code: 'CONFLICT' },
  'Only accrued rakeback can be voided',
);
