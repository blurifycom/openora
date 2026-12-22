import { eq, sql } from 'drizzle-orm';
import type { User, TwoFactorChallengeMethod, ClientMeta } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import { createAccountLockedError } from '../login/login.errors.js';
import { isActiveLockout } from '../login/make-login-security-state.js';
import { computeLockoutTier } from '../login/compute-lockout-tier.js';
import type { TwoFactorLockoutDeps } from './two-factor.types.js';

export async function recordTwoFactorFailure(
  deps: TwoFactorLockoutDeps,
  userId: User['id'],
  method: TwoFactorChallengeMethod,
  meta: ClientMeta,
): Promise<void> {
  const { lockoutUntil } = await countTwoFactorFailure(deps, userId, method, meta);
  if (lockoutUntil) {
    throw createAccountLockedError(lockoutUntil);
  }
}

export async function countTwoFactorFailure(
  deps: TwoFactorLockoutDeps,
  userId: User['id'],
  method: TwoFactorChallengeMethod,
  meta: ClientMeta,
): Promise<{ attemptsRemaining: number | undefined; lockoutUntil: Date | null }> {
  const counted = await deps.drizzle.db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        failedAttempts: user.failedTwoFactorAttempts,
        lockoutCount: user.twoFactorLockoutCount,
        lastFailedAt: user.lastFailedTwoFactorAt,
        lockoutUntil: user.twoFactorLockoutUntil,
      })
      .from(user)
      .where(eq(user.id, userId))
      .for('update')
      .limit(1);

    if (!row) {
      return null;
    }
    if (row.lockoutUntil && isActiveLockout(row.lockoutUntil)) {
      return { attemptsRemaining: 0, lockoutUntil: row.lockoutUntil, locking: false };
    }

    const attempts = row.failedAttempts + 1;
    const isLocking = attempts >= deps.config.maxAttempts;
    const { durationMs } = computeLockoutTier({
      lockoutCount: row.lockoutCount,
      lastFailedLoginAt: row.lastFailedAt,
      nowMs: Date.now(),
      fallbackDurationMs: deps.config.durationMs,
    });
    const lockoutUntil = isLocking ? new Date(Date.now() + durationMs) : null;

    await tx
      .update(user)
      .set({
        failedTwoFactorAttempts: isLocking ? 0 : attempts,
        lastFailedTwoFactorAt: sql`now()`,
        ...(isLocking
          ? {
              twoFactorLockoutUntil: lockoutUntil,
              twoFactorLockoutCount: row.lockoutCount + 1,
            }
          : {}),
      })
      .where(eq(user.id, userId));

    return {
      attemptsRemaining: isLocking ? 0 : Math.max(deps.config.maxAttempts - attempts, 0),
      lockoutUntil,
      locking: isLocking,
    };
  });

  if (!counted) {
    return { attemptsRemaining: undefined, lockoutUntil: null };
  }
  const { attemptsRemaining, lockoutUntil, locking } = counted;
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  deps.events.emit('identity.2fa.failed', {
    userId,
    playerId,
    method,
    attemptsRemaining,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });

  if (locking && lockoutUntil) {
    deps.events.emit('identity.2fa.lockout.triggered', {
      userId,
      playerId,
      lockoutUntil: lockoutUntil.toISOString(),
      ip: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
    });
  }
  return { attemptsRemaining, lockoutUntil };
}
