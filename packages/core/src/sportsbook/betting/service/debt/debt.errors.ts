import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const SportsbookDebtNotFoundError = makeNotFoundError('SportsbookDebt');

export const SportsbookDebtClearedError = makeConflictError(
  { name: 'SportsbookDebtClearedError', code: 'CONFLICT' },
  'This debt has nothing outstanding',
  { reason: 'debt_cleared' },
);

export const SportsbookDebtNothingCollectedError = makeConflictError(
  { name: 'SportsbookDebtNothingCollectedError', code: 'CONFLICT' },
  'The player balance holds nothing to collect',
  { reason: 'nothing_collected' },
);

export const SportsbookDebtIdempotencyKeyReusedError = makeConflictError(
  { name: 'SportsbookDebtIdempotencyKeyReusedError', code: 'CONFLICT' },
  'This idempotency key was already used for another debt request',
  { reason: 'idempotency_key_reused' },
);
