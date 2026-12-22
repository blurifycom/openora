import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { user } from '../../schema/index.js';
import { SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { UserNotFoundError } from '../shared/shared.errors.js';
import { clearLockout } from './clear-lockout.js';
import { loginShadowSet, loginShadowKey } from './login-shadow-key.js';
import { makeLoginRateLimitKey, usernameLoginThrottleKey } from './login-throttle-key.js';

export async function unlockUser(
  deps: IdentityDeps,
  userId: User['id'],
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const existingUser = findOneOrThrow(
    await deps.drizzle.db
      .select({
        id: user.id,
        email: user.email,
        username: user.username,
        failedLoginAttempts: user.failedLoginAttempts,
        lockoutUntil: user.lockoutUntil,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1),
    new UserNotFoundError(userId),
  );

  await clearLockout(deps, userId);
  await deps.limiter?.reset(makeLoginRateLimitKey(existingUser.email));
  if (existingUser.username) {
    const usernameKey = usernameLoginThrottleKey(existingUser.username.toLowerCase());
    await deps.limiter?.reset(makeLoginRateLimitKey(usernameKey));
    await loginShadowSet(deps, loginShadowKey(usernameKey), {
      failedAttempts: 0,
      lockoutUntil: null,
      lockoutCount: 0,
      lastLockoutAt: null,
      lastFailedLoginAt: null,
    });
  }

  deps.events.emit('identity.user.unlocked', {
    userId,
    email: existingUser.email,
    actorId,
    previousFailedAttempts: existingUser.failedLoginAttempts,
    previousLockoutUntil: existingUser.lockoutUntil
      ? existingUser.lockoutUntil.toISOString()
      : null,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });

  return SUCCESS;
}
