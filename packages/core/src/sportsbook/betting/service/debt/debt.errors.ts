import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const SportsbookDebtNotFoundError = makeNotFoundError('SportsbookDebt');

export const SportsbookDebtClearedError = makeConflictError(
  'SportsbookDebtClearedError',
  'This debt has nothing outstanding',
  { reason: 'debt_cleared' },
);

export const SportsbookDebtNothingCollectedError = makeConflictError(
  'SportsbookDebtNothingCollectedError',
  'The player balance holds nothing to collect',
  { reason: 'nothing_collected' },
);

export const SportsbookDebtIdempotencyKeyReusedError = makeConflictError(
  'SportsbookDebtIdempotencyKeyReusedError',
  'This idempotency key was already used for another debt request',
  { reason: 'idempotency_key_reused' },
);
