import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export function clearLockout(deps: IdentityDeps, userId: User['id']) {
  return deps.drizzle.db
    .update(user)
    .set({ failedLoginAttempts: 0, lockoutUntil: null })
    .where(eq(user.id, userId));
}

export function resetLockoutTier(deps: IdentityDeps, userId: User['id']) {
  return deps.drizzle.db
    .update(user)
    .set({
      failedLoginAttempts: 0,
      lockoutUntil: null,
      lockoutCount: 0,
      lastLockoutAt: null,
      lastFailedLoginAt: null,
    })
    .where(eq(user.id, userId));
}
