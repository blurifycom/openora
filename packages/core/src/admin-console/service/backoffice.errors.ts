import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const UserNotFoundError = makeNotFoundError('User');

export const TransactionNotFoundError = makeNotFoundError('Transaction');

export const GameNotFoundError = makeNotFoundError('Game');

export const SelfAccountLockoutError = makeConflictError(
  'User',
  'You cannot disable your own account or change your own role',
  { reason: 'self_lockout' },
);

export const LastActiveSuperAdminError = makeConflictError(
  'User',
  'The last active super-admin cannot be disabled or demoted',
  { reason: 'last_active_super_admin' },
);

export const GamePerformanceTrendRangeError = createDomainError<[message: string]>(
  'GamePerformanceTrendRangeError',
  (message) => message,
);
