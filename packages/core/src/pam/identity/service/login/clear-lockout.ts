import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export const OPEN_LOCKOUT = { failedLoginAttempts: 0, lockoutUntil: null };

export const CLEARED_LOCKOUT = {
  ...OPEN_LOCKOUT,
  lockoutCount: 0,
  lastLockoutAt: null,
  lastFailedLoginAt: null,
};

export function clearLockout({ drizzle }: Pick<IdentityDeps, 'drizzle'>, userId: User['id']) {
  return drizzle.db.update(user).set(OPEN_LOCKOUT).where(eq(user.id, userId));
}

export function resetLockoutTier({ drizzle }: Pick<IdentityDeps, 'drizzle'>, userId: User['id']) {
  return drizzle.db.update(user).set(CLEARED_LOCKOUT).where(eq(user.id, userId));
}
