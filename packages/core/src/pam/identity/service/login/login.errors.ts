import { ORPCError } from '@orpc/server';

export function createAccountLockedError(lockoutUntil: Date) {
  return new ORPCError('UNAUTHORIZED', {
    message: 'Account is temporarily locked. Please try again later.',
    data: {
      code: 'ACCOUNT_LOCKED',
      attemptsRemaining: 0,
      lockoutUntil: lockoutUntil.toISOString(),
    },
  });
}
