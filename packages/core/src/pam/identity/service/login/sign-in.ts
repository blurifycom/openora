import { ORPCError } from '@orpc/server';
import { parseCookies } from 'better-auth/cookies';
import { hashPassword } from 'better-auth/crypto';
import { eq, sql, and, isNull } from 'drizzle-orm';
import { MINUTE_MS, type LoginInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user, session } from '../../schema/index.js';
import { captureTimezone } from './capture-timezone.js';
import { withoutTrustDeviceCookie } from '../device/without-trust-device-cookie.js';
import { createAccountLockedError } from './login.errors.js';
import {
  hasFailedLoginWindowExpired,
  DEFAULT_LOCKOUT_DURATION_MS,
  computeLockoutTier,
} from './compute-lockout-tier.js';
import { makeLoginSecurityState, DEFAULT_MAX_LOGIN_ATTEMPTS } from './make-login-security-state.js';
import { assertCountryAllowed } from '../eligibility/assert-country-allowed.js';
import {
  expireSessionToken,
  SESSION_DURATION_IN_SECONDS,
} from '../session/expire-session-token.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { matchesAudience } from '../shared/matches-audience.js';
import { type BetterAuthUser, toIso, toUser } from '../shared/to-user.js';
import { isTrustedDevice } from '../device/is-trusted-device.js';
import { getTrustedDeviceDays } from '../device/get-trusted-device-days.js';
import { resolveTwoFactorMethod } from '../two-factor/resolve-two-factor-method.js';
import { NO_ROLE } from './account-role.js';
import { assertLoginNotBlocked } from './assert-login-not-blocked.js';
import { clearLockout, resetLockoutTier } from './clear-lockout.js';
import {
  type FakeLoginShadow,
  loginShadowGet,
  loginShadowKey,
  loginShadowSet,
} from './login-shadow-key.js';
import { loginThrottleKey, makeLoginRateLimitKey } from './login-throttle-key.js';

function makeLoginIpRateLimitKey(ip: string): `login-ip:${string}` {
  return `login-ip:${ip}`;
}

function hasTrustDeviceCookie(headers: Headers): boolean {
  const cookieHeader = headers.get('cookie');
  if (!cookieHeader) {
    return false;
  }
  for (const [name] of parseCookies(cookieHeader)) {
    if (name.endsWith('.trust_device')) {
      return true;
    }
  }
  return false;
}

const LOGIN_RATE_LIMIT = { limit: 10, windowMs: 5 * MINUTE_MS, onUnavailable: 'deny' } as const;

const DEFAULT_LOGIN_IP_RATE_LIMIT = {
  limit: 100,
  windowMs: 15 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

function createInvalidCredentialsError() {
  return new ORPCError('UNAUTHORIZED', {
    message: 'Invalid email or password',
    data: { code: 'INVALID_EMAIL_OR_PASSWORD' },
  });
}

function hasErrorCode(error: unknown, code: string) {
  if (typeof error !== 'object' || error === null || !('data' in error)) {
    return false;
  }

  const data = error.data;
  return typeof data === 'object' && data !== null && 'code' in data && data.code === code;
}

function computeLockoutState({
  attempts,
  maxAttempts,
  durationMs,
  nowMs,
}: {
  attempts: number;
  maxAttempts: number;
  durationMs: number;
  nowMs: number;
}) {
  const isLocking = attempts >= maxAttempts;
  return { isLocking, lockoutUntil: isLocking ? new Date(nowMs + durationMs) : null };
}

export async function signIn(
  deps: IdentityDeps,
  input: LoginInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  const ipRateLimitOptions = deps.options?.loginIpRateLimit;
  if (ipRateLimitOptions?.enabled ?? true) {
    await assertRateLimit(deps.limiter, makeLoginIpRateLimitKey(ip ?? 'unknown'), {
      ...DEFAULT_LOGIN_IP_RATE_LIMIT,
      ...(ipRateLimitOptions?.limit !== undefined ? { limit: ipRateLimitOptions.limit } : {}),
      ...(ipRateLimitOptions?.windowMs !== undefined
        ? { windowMs: ipRateLimitOptions.windowMs }
        : {}),
    });
  }

  const { username } = input;
  const byUsername = username !== undefined;
  const throttleKey = loginThrottleKey(input);
  await assertRateLimit(deps.limiter, makeLoginRateLimitKey(throttleKey), LOGIN_RATE_LIMIT);
  const email = await resolveLoginEmail(deps, input);

  const configLockoutEnabled = deps.options?.lockout?.enabled ?? true;
  const [existingUserRow] = await deps.drizzle.db
    .select({
      id: user.id,
      email: user.email,
      isActive: user.isActive,
      failedLoginAttempts: user.failedLoginAttempts,
      lockoutUntil: user.lockoutUntil,
      lockoutCount: user.lockoutCount,
      lastLockoutAt: user.lastLockoutAt,
      lastFailedLoginAt: user.lastFailedLoginAt,
      role: user.role,
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
      requireTwoFactorOnLogin: user.requireTwoFactorOnLogin,
    })
    .from(user)
    .where(eq(user.email, email ?? ''))
    .limit(1);
  let existingUser:
    | Pick<
        typeof user.$inferSelect,
        | 'id'
        | 'email'
        | 'isActive'
        | 'failedLoginAttempts'
        | 'lockoutUntil'
        | 'lockoutCount'
        | 'lastLockoutAt'
        | 'lastFailedLoginAt'
        | 'role'
        | 'rgBlocked'
        | 'rgBlockedUntil'
        | 'requireTwoFactorOnLogin'
      >
    | undefined = existingUserRow;

  const isAdmin = existingUser?.role === 'admin';
  const bypassForAdmins = deps.options?.lockout?.bypassForAdmins ?? false;
  const lockoutEnabled = configLockoutEnabled && !(isAdmin && bypassForAdmins);
  const accountLockout = lockoutEnabled && !byUsername;
  const shadowLockout = lockoutEnabled && (byUsername || !existingUser);

  const nowMs = Date.now();
  let isAccountLockHeld = false;
  if (lockoutEnabled && existingUser?.lockoutUntil) {
    isAccountLockHeld = new Date(existingUser.lockoutUntil) > new Date(nowMs);
    if (isAccountLockHeld && !byUsername) {
      throw createAccountLockedError(new Date(existingUser.lockoutUntil));
    }
  }
  if (lockoutEnabled && existingUser?.lockoutUntil && !isAccountLockHeld) {
    await clearLockout(deps, existingUser.id);
    existingUser = { ...existingUser, failedLoginAttempts: 0, lockoutUntil: null };
  }

  if (
    lockoutEnabled &&
    existingUser &&
    !isAccountLockHeld &&
    hasFailedLoginWindowExpired(existingUser.lastFailedLoginAt, existingUser.lastLockoutAt, nowMs)
  ) {
    await resetLockoutTier(deps, existingUser.id);
    existingUser = {
      ...existingUser,
      failedLoginAttempts: 0,
      lockoutUntil: null,
      lockoutCount: 0,
      lastLockoutAt: null,
      lastFailedLoginAt: null,
    };
  }

  let fakeLoginShadow: FakeLoginShadow | undefined;
  if (shadowLockout) {
    fakeLoginShadow = await loginShadowGet(deps, loginShadowKey(throttleKey));
    if (fakeLoginShadow?.lastFailedLoginAt) {
      const lastFailedLoginAt = new Date(fakeLoginShadow.lastFailedLoginAt);
      if (hasFailedLoginWindowExpired(lastFailedLoginAt, null, nowMs)) {
        fakeLoginShadow = {
          failedAttempts: 0,
          lockoutUntil: null,
          lockoutCount: 0,
          lastLockoutAt: null,
          lastFailedLoginAt: null,
        };
      }
    }
    if (fakeLoginShadow?.lockoutUntil) {
      if (new Date(fakeLoginShadow.lockoutUntil) > new Date()) {
        throw createAccountLockedError(new Date(fakeLoginShadow.lockoutUntil));
      }
      fakeLoginShadow = { ...fakeLoginShadow, failedAttempts: 0, lockoutUntil: null };
    }
  }

  let signInHeaders = headers;
  if (existingUser && deps.trustedDevices && hasTrustDeviceCookie(headers)) {
    const trusted =
      !existingUser.requireTwoFactorOnLogin &&
      (await isTrustedDevice(deps.trustedDevices, existingUser.id, userAgent));
    if (!trusted) {
      signInHeaders = withoutTrustDeviceCookie(headers);
    }
  }

  try {
    if (email === undefined || isAccountLockHeld) {
      await hashPassword(input.password);
      throw createInvalidCredentialsError();
    }
    const authResponse = await deps.auth.api.signInEmail({
      body: { email, password: input.password, rememberMe: input.rememberMe },
      headers: signInHeaders,
      asResponse: true,
    });
    await ensureOk(authResponse);

    const playerId = existingUser
      ? await assertLoginNotBlocked(deps, existingUser, { ip, userAgent })
      : null;

    const body = (await authResponse.json()) as {
      user?: BetterAuthUser;
      token?: string;
      session?: { expiresAt: string | Date };
      twoFactorRedirect?: boolean;
    };

    await assertCountryAllowed(deps.geoCheck, existingUser ?? NO_ROLE, ip, async (countryCode) => {
      await expireSessionToken(deps, body.token);
      deps.events.emit('identity.user.login.failed', {
        email,
        reason: 'geo_blocked',
        countryCode,
        ip,
        userAgent,
      });
    });

    if (input.audience && existingUser && !matchesAudience(existingUser.role, input.audience)) {
      await expireSessionToken(deps, body.token);
      deps.events.emit('identity.user.login.failed', {
        email,
        reason: 'audience_mismatch',
        ip,
        userAgent,
      });
      throw new ORPCError('FORBIDDEN', {
        message: 'This account cannot sign in here.',
        data: { code: 'AUDIENCE_MISMATCH' },
      });
    }

    forwardCookies(authResponse, resHeaders);

    if (body.twoFactorRedirect || !body.user || !body.token) {
      return {
        twoFactorRedirect: true,
        trustedDeviceDays: getTrustedDeviceDays(deps.trustedDevices),
        ...(existingUser
          ? { twoFactorMethod: await resolveTwoFactorMethod(deps, existingUser.id) }
          : {}),
      };
    }

    if (accountLockout && existingUser) {
      await clearLockout(deps, existingUser.id);
    }
    if (shadowLockout && fakeLoginShadow) {
      await loginShadowSet(deps, loginShadowKey(throttleKey), {
        failedAttempts: 0,
        lockoutUntil: null,
        lockoutCount: 0,
        lastLockoutAt: null,
        lastFailedLoginAt: null,
      });
    }

    await deps.drizzle.db
      .update(session)
      .set({ ipAddress: ip, userAgent })
      .where(eq(session.token, body.token));
    deps.events.emit('identity.user.login', {
      userId: body.user.id,
      playerId,
      ip,
      userAgent,
    });
    deps.events.emit('identity.authentication.succeeded', {
      userId: body.user.id,
      playerId,
      method: 'password',
      ip,
      userAgent,
    });
    await captureTimezone(deps.playerProvisioning, body.user.id, input.timezone);
    const sessionDurationSeconds =
      deps.auth.options.session?.expiresIn ?? SESSION_DURATION_IN_SECONDS;
    const expiresAt = body.session?.expiresAt
      ? toIso(body.session.expiresAt)
      : new Date(Date.now() + sessionDurationSeconds * 1000).toISOString();
    return {
      user: toUser(body.user),
      session: { token: body.token, expiresAt },
      security: makeLoginSecurityState({
        failedLoginAttempts: 0,
        maxAttempts: deps.options?.lockout?.maxAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS,
        lockoutUntil: null,
      }),
    };
  } catch (error) {
    if (
      error instanceof ORPCError &&
      error.code === 'FORBIDDEN' &&
      (hasErrorCode(error, 'RG_BLOCKED') ||
        hasErrorCode(error, 'ACCOUNT_SUSPENDED') ||
        hasErrorCode(error, 'ACCOUNT_INACTIVE') ||
        hasErrorCode(error, 'GEO_BLOCKED') ||
        hasErrorCode(error, 'AUDIENCE_MISMATCH'))
    ) {
      throw error;
    }
    const isAccountLocked =
      error instanceof ORPCError &&
      error.code === 'UNAUTHORIZED' &&
      hasErrorCode(error, 'ACCOUNT_LOCKED');
    const isCredentialFailure =
      error instanceof ORPCError && error.code === 'UNAUTHORIZED' && !isAccountLocked;

    let attemptsRemaining: number | undefined;
    if (accountLockout && existingUser && isCredentialFailure) {
      const maxAttempts = deps.options?.lockout?.maxAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS;
      const fallbackDurationMs = deps.options?.lockout?.durationMs ?? DEFAULT_LOCKOUT_DURATION_MS;
      const [row] = await deps.drizzle.db
        .update(user)
        .set({
          failedLoginAttempts: sql`${user.failedLoginAttempts} + 1`,
          lastFailedLoginAt: new Date(),
        })
        .where(eq(user.id, existingUser.id))
        .returning({ failedLoginAttempts: user.failedLoginAttempts });
      const newAttempts = row?.failedLoginAttempts ?? existingUser.failedLoginAttempts + 1;
      attemptsRemaining = Math.max(maxAttempts - newAttempts, 0);
      const { isLocking } = computeLockoutState({
        attempts: newAttempts,
        maxAttempts,
        durationMs: fallbackDurationMs,
        nowMs: Date.now(),
      });

      if (isLocking) {
        const nowMs = Date.now();
        const { tier, durationMs } = computeLockoutTier({
          lockoutCount: existingUser.lockoutCount ?? 0,
          lastFailedLoginAt: existingUser.lastFailedLoginAt ?? null,
          fallbackLastLockoutAt: existingUser.lastLockoutAt ?? null,
          nowMs,
          fallbackDurationMs,
        });
        const lockoutUntil = new Date(nowMs + durationMs);
        const [lockoutRow] = await deps.drizzle.db
          .update(user)
          .set({ lockoutUntil, lockoutCount: tier, lastLockoutAt: new Date(nowMs) })
          .where(and(eq(user.id, existingUser.id), isNull(user.lockoutUntil)))
          .returning({ lockoutUntil: user.lockoutUntil });

        if (!lockoutRow) {
          const [current] = await deps.drizzle.db
            .select({ lockoutUntil: user.lockoutUntil })
            .from(user)
            .where(eq(user.id, existingUser.id))
            .limit(1);
          if (current?.lockoutUntil) {
            throw createAccountLockedError(current.lockoutUntil);
          }
          throw new ORPCError('INTERNAL_SERVER_ERROR', {
            message: 'Unable to establish account lockout.',
          });
        }

        await deps.limiter?.reset(makeLoginRateLimitKey(throttleKey));

        deps.events.emit('identity.user.lockout.triggered', {
          userId: existingUser.id,
          email: existingUser.email,
          tier,
          lockoutUntil: lockoutUntil.toISOString(),
          ip,
          userAgent,
        });

        throw createAccountLockedError(lockoutUntil);
      }
    } else if (shadowLockout && isCredentialFailure) {
      const maxAttempts = deps.options?.lockout?.maxAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS;
      const fallbackDurationMs = deps.options?.lockout?.durationMs ?? DEFAULT_LOCKOUT_DURATION_MS;
      const newAttempts = (fakeLoginShadow?.failedAttempts ?? 0) + 1;
      attemptsRemaining = Math.max(maxAttempts - newAttempts, 0);
      const { isLocking } = computeLockoutState({
        attempts: newAttempts,
        maxAttempts,
        durationMs: fallbackDurationMs,
        nowMs: Date.now(),
      });

      if (isLocking) {
        const nowMs = Date.now();
        const { tier, durationMs } = computeLockoutTier({
          lockoutCount: fakeLoginShadow?.lockoutCount ?? 0,
          lastFailedLoginAt: fakeLoginShadow?.lastFailedLoginAt
            ? new Date(fakeLoginShadow.lastFailedLoginAt)
            : null,
          fallbackLastLockoutAt: fakeLoginShadow?.lastLockoutAt
            ? new Date(fakeLoginShadow.lastLockoutAt)
            : null,
          nowMs,
          fallbackDurationMs,
        });
        const lockoutUntil = new Date(nowMs + durationMs);
        await loginShadowSet(deps, loginShadowKey(throttleKey), {
          failedAttempts: newAttempts,
          lockoutUntil: lockoutUntil.toISOString(),
          lockoutCount: tier,
          lastLockoutAt: new Date(nowMs).toISOString(),
          lastFailedLoginAt: new Date(nowMs).toISOString(),
        });

        await deps.limiter?.reset(makeLoginRateLimitKey(throttleKey));

        if (existingUser) {
          deps.events.emit('identity.user.lockout.triggered', {
            userId: existingUser.id,
            email: existingUser.email,
            tier,
            lockoutUntil: lockoutUntil.toISOString(),
            ip,
            userAgent,
          });
        }

        throw createAccountLockedError(lockoutUntil);
      }

      await loginShadowSet(deps, loginShadowKey(throttleKey), {
        failedAttempts: newAttempts,
        lockoutUntil: null,
        lockoutCount: fakeLoginShadow?.lockoutCount ?? 0,
        lastLockoutAt: fakeLoginShadow?.lastLockoutAt ?? null,
        lastFailedLoginAt: new Date().toISOString(),
      });
    }

    const reason = isCredentialFailure ? 'invalid_credentials' : 'error';
    deps.events.emit('identity.user.login.failed', {
      ...(email === undefined ? {} : { email }),
      ...(username === undefined ? {} : { username }),
      reason,
      ip,
      userAgent,
      ...(attemptsRemaining !== undefined ? { attemptsRemaining } : {}),
    });
    if (isCredentialFailure && error instanceof ORPCError && attemptsRemaining !== undefined) {
      const maxAttempts = deps.options?.lockout?.maxAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS;
      const security = makeLoginSecurityState({
        failedLoginAttempts: attemptsRemaining === undefined ? 0 : maxAttempts - attemptsRemaining,
        maxAttempts,
        lockoutUntil: null,
      });
      throw new ORPCError('UNAUTHORIZED', {
        message: error.message,
        data: { ...error.data, ...security },
      });
    }
    throw error;
  }
}

async function resolveLoginEmail(
  deps: IdentityDeps,
  { email, username }: LoginInput,
): Promise<string | undefined> {
  if (username === undefined) {
    return email?.toLowerCase();
  }
  const [row] = await deps.drizzle.db
    .select({ email: user.email })
    .from(user)
    .where(sql`lower(${user.username}) = ${username.toLowerCase()}`)
    .limit(1);
  return row?.email.toLowerCase();
}
