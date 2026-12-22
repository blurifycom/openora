import { ORPCError } from '@orpc/server';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { ClientMeta } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { computeLockoutTier, DEFAULT_LOCKOUT_DURATION_MS } from './compute-lockout-tier.js';
import type { LoginAccount, SignInLockout } from './load-sign-in-lockout.js';
import { createAccountLockedError } from './login.errors.js';
import { type FakeLoginShadow, loginShadowKey, loginShadowSet } from './login-shadow-key.js';
import { makeLoginRateLimitKey } from './login-throttle-key.js';
import { makeLoginSecurityState, maxLoginAttempts } from './make-login-security-state.js';

type SignInAttempt = SignInLockout & {
  email: string | undefined;
  username: string | undefined;
  throttleKey: string;
  meta: ClientMeta;
};

const PASSED_THROUGH_REFUSALS = [
  'RG_BLOCKED',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_INACTIVE',
  'GEO_BLOCKED',
  'AUDIENCE_MISMATCH',
];

function hasErrorCode(error: unknown, code: string) {
  if (typeof error !== 'object' || error === null || !('data' in error)) {
    return false;
  }

  const data = error.data;
  return typeof data === 'object' && data !== null && 'code' in data && data.code === code;
}

export async function rejectSignIn(
  deps: IdentityDeps,
  error: unknown,
  attempt: SignInAttempt,
): Promise<never> {
  if (
    error instanceof ORPCError &&
    error.code === 'FORBIDDEN' &&
    PASSED_THROUGH_REFUSALS.some((code) => hasErrorCode(error, code))
  ) {
    throw error;
  }
  const credentialError =
    error instanceof ORPCError &&
    error.code === 'UNAUTHORIZED' &&
    !hasErrorCode(error, 'ACCOUNT_LOCKED')
      ? error
      : null;
  const attemptsRemaining = credentialError ? await recordFailedAttempt(deps, attempt) : undefined;
  const { email, username, meta } = attempt;
  deps.events.emit('identity.user.login.failed', {
    ...(email === undefined ? {} : { email }),
    ...(username === undefined ? {} : { username }),
    reason: credentialError ? 'invalid_credentials' : 'error',
    ip: meta.ip,
    userAgent: meta.userAgent,
    ...(attemptsRemaining !== undefined ? { attemptsRemaining } : {}),
  });
  if (credentialError && attemptsRemaining !== undefined) {
    const maxAttempts = maxLoginAttempts(deps.options);
    const security = makeLoginSecurityState({
      failedLoginAttempts: maxAttempts - attemptsRemaining,
      maxAttempts,
      lockoutUntil: null,
    });
    throw new ORPCError('UNAUTHORIZED', {
      message: credentialError.message,
      data: { ...credentialError.data, ...security },
    });
  }
  throw error;
}

async function recordFailedAttempt(deps: IdentityDeps, attempt: SignInAttempt) {
  if (attempt.accountLockout && attempt.account) {
    return recordAccountFailure(deps, attempt.account, attempt);
  }
  return attempt.shadowLockout ? recordShadowFailure(deps, attempt) : undefined;
}

function nextLockout(
  deps: IdentityDeps,
  previous: {
    lockoutCount: number;
    lastFailedLoginAt: Date | null;
    fallbackLastLockoutAt: Date | null;
  },
) {
  const nowMs = Date.now();
  const { tier, durationMs } = computeLockoutTier({
    ...previous,
    nowMs,
    fallbackDurationMs: deps.options?.lockout?.durationMs ?? DEFAULT_LOCKOUT_DURATION_MS,
  });
  return { tier, lockoutUntil: new Date(nowMs + durationMs), lockedAt: new Date(nowMs) };
}

async function announceLockout(
  deps: IdentityDeps,
  { throttleKey, meta }: SignInAttempt,
  {
    account,
    tier,
    lockoutUntil,
  }: { account: LoginAccount | undefined; tier: number; lockoutUntil: Date },
) {
  await deps.limiter.reset(makeLoginRateLimitKey(throttleKey));
  if (account) {
    deps.events.emit('identity.user.lockout.triggered', {
      userId: account.id,
      email: account.email,
      tier,
      lockoutUntil: lockoutUntil.toISOString(),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }
}

async function recordAccountFailure(
  deps: IdentityDeps,
  account: LoginAccount,
  attempt: SignInAttempt,
) {
  const maxAttempts = maxLoginAttempts(deps.options);
  const [row] = await deps.drizzle.db
    .update(user)
    .set({
      failedLoginAttempts: sql`${user.failedLoginAttempts} + 1`,
      lastFailedLoginAt: new Date(),
    })
    .where(eq(user.id, account.id))
    .returning({ failedLoginAttempts: user.failedLoginAttempts });
  const newAttempts = row?.failedLoginAttempts ?? account.failedLoginAttempts + 1;
  if (newAttempts < maxAttempts) {
    return maxAttempts - newAttempts;
  }
  const { tier, lockoutUntil, lockedAt } = nextLockout(deps, {
    lockoutCount: account.lockoutCount ?? 0,
    lastFailedLoginAt: account.lastFailedLoginAt ?? null,
    fallbackLastLockoutAt: account.lastLockoutAt ?? null,
  });
  await lockAccount(deps, account, { lockoutUntil, lockoutCount: tier, lastLockoutAt: lockedAt });
  await announceLockout(deps, attempt, { account, tier, lockoutUntil });
  throw createAccountLockedError(lockoutUntil);
}

async function lockAccount(
  deps: IdentityDeps,
  account: LoginAccount,
  lockout: { lockoutUntil: Date; lockoutCount: number; lastLockoutAt: Date },
) {
  const [locked] = await deps.drizzle.db
    .update(user)
    .set(lockout)
    .where(and(eq(user.id, account.id), isNull(user.lockoutUntil)))
    .returning({ lockoutUntil: user.lockoutUntil });
  if (locked) {
    return;
  }
  const [current] = await deps.drizzle.db
    .select({ lockoutUntil: user.lockoutUntil })
    .from(user)
    .where(eq(user.id, account.id))
    .limit(1);
  if (current?.lockoutUntil) {
    throw createAccountLockedError(current.lockoutUntil);
  }
  throw new ORPCError('INTERNAL_SERVER_ERROR', {
    message: 'Unable to establish account lockout.',
  });
}

function toDate(value: string | null | undefined) {
  return value ? new Date(value) : null;
}

async function recordShadowFailure(deps: IdentityDeps, attempt: SignInAttempt) {
  const { shadow, throttleKey, account } = attempt;
  const maxAttempts = maxLoginAttempts(deps.options);
  const newAttempts = (shadow?.failedAttempts ?? 0) + 1;
  const key = loginShadowKey(throttleKey);
  const next: FakeLoginShadow = {
    failedAttempts: newAttempts,
    lockoutUntil: null,
    lockoutCount: shadow?.lockoutCount ?? 0,
    lastLockoutAt: shadow?.lastLockoutAt ?? null,
    lastFailedLoginAt: new Date().toISOString(),
  };
  if (newAttempts < maxAttempts) {
    await loginShadowSet(deps, key, next);
    return maxAttempts - newAttempts;
  }
  const { tier, lockoutUntil, lockedAt } = nextLockout(deps, {
    lockoutCount: next.lockoutCount,
    lastFailedLoginAt: toDate(shadow?.lastFailedLoginAt),
    fallbackLastLockoutAt: toDate(shadow?.lastLockoutAt),
  });
  await loginShadowSet(deps, key, {
    failedAttempts: newAttempts,
    lockoutUntil: lockoutUntil.toISOString(),
    lockoutCount: tier,
    lastLockoutAt: lockedAt.toISOString(),
    lastFailedLoginAt: lockedAt.toISOString(),
  });
  await announceLockout(deps, attempt, { account, tier, lockoutUntil });
  throw createAccountLockedError(lockoutUntil);
}
