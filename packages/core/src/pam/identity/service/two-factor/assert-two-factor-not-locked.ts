import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import { isActiveLockout } from '../login/make-login-security-state.js';
import { createAccountLockedError } from '../login/login.errors.js';
import type { TwoFactorLockoutDeps } from './two-factor.types.js';

export async function assertTwoFactorNotLocked(
  deps: TwoFactorLockoutDeps,
  userId: User['id'],
): Promise<void> {
  const [row] = await deps.drizzle.db
    .select({ lockoutUntil: user.twoFactorLockoutUntil })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);

  if (isActiveLockout(row?.lockoutUntil)) {
    throw createAccountLockedError(row?.lockoutUntil ?? new Date());
  }
}
