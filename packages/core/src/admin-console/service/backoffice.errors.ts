import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const UserNotFoundError = makeNotFoundError('User', 'NOT_FOUND');

export const TransactionNotFoundError = makeNotFoundError('Transaction', 'NOT_FOUND');

export const GameNotFoundError = makeNotFoundError('Game', 'NOT_FOUND');

export const SelfAccountLockoutError = makeConflictError(
  { name: 'User', code: 'CONFLICT' },
  'You cannot disable your own account or change your own role',
  { reason: 'self_lockout' },
);

export const LastActiveSuperAdminError = makeConflictError(
  { name: 'User', code: 'CONFLICT' },
  'The last active super-admin cannot be disabled or demoted',
  { reason: 'last_active_super_admin' },
);

export const GamePerformanceTrendRangeError = createDomainError<[message: string]>(
  { name: 'GamePerformanceTrendRangeError', code: 'BAD_REQUEST' },
  (message) => message,
);
