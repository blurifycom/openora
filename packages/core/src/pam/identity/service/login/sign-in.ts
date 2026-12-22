import { eq, sql } from 'drizzle-orm';
import { MINUTE_MS, type ClientMeta, type LoginInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user, session } from '../../schema/index.js';
import { getTrustedDeviceDays } from '../device/get-trusted-device-days.js';
import { SESSION_DURATION_IN_SECONDS } from '../session/expire-session-token.js';
import type { IdentityDeps } from '../shared/deps.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { type BetterAuthUser, toIso, toUser } from '../shared/to-user.js';
import { resolveTwoFactorMethod } from '../two-factor/resolve-two-factor-method.js';
import { authenticateSignIn, withoutUntrustedDeviceCookie } from './authenticate-sign-in.js';
import { captureTimezone } from './capture-timezone.js';
import { clearLockout } from './clear-lockout.js';
import { loadSignInLockout, type SignInLockout } from './load-sign-in-lockout.js';
import { CLEARED_LOGIN_SHADOW, loginShadowKey, loginShadowSet } from './login-shadow-key.js';
import { loginThrottleKey, makeLoginRateLimitKey } from './login-throttle-key.js';
import { makeUnlockedSecurityState } from './make-login-security-state.js';
import { rejectSignIn } from './reject-sign-in.js';

const LOGIN_RATE_LIMIT = { limit: 10, windowMs: 5 * MINUTE_MS, onUnavailable: 'deny' } as const;

const DEFAULT_LOGIN_IP_RATE_LIMIT = {
  limit: 100,
  windowMs: 15 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

function makeLoginIpRateLimitKey(ip: string): `login-ip:${string}` {
  return `login-ip:${ip}`;
}

async function assertLoginIpRateLimit(deps: IdentityDeps, ip: string | null) {
  const options = deps.options?.loginIpRateLimit;
  if (options?.enabled ?? true) {
    await assertRateLimit(deps.limiter, makeLoginIpRateLimitKey(ip ?? 'unknown'), {
      ...DEFAULT_LOGIN_IP_RATE_LIMIT,
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      ...(options?.windowMs !== undefined ? { windowMs: options.windowMs } : {}),
    });
  }
}

export async function signIn(
  deps: IdentityDeps,
  input: LoginInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const meta = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  await assertLoginIpRateLimit(deps, meta.ip);

  const { username } = input;
  const throttleKey = loginThrottleKey(input);
  await assertRateLimit(deps.limiter, makeLoginRateLimitKey(throttleKey), LOGIN_RATE_LIMIT);
  const email = await resolveLoginEmail(deps, input);
  const lockout = await loadSignInLockout(deps, {
    email,
    byUsername: username !== undefined,
    throttleKey,
  });
  const { account, isAccountLockHeld } = lockout;
  const signInHeaders = await withoutUntrustedDeviceCookie(deps, { account, headers, meta });

  try {
    const { authResponse, body, playerId } = await authenticateSignIn(deps, {
      input,
      email,
      account,
      isAccountLockHeld,
      headers: signInHeaders,
      meta,
    });
    forwardCookies(authResponse, resHeaders);

    if (body.twoFactorRedirect || !body.user || !body.token) {
      return {
        twoFactorRedirect: true,
        trustedDeviceDays: getTrustedDeviceDays(deps.trustedDevices),
        ...(account ? { twoFactorMethod: await resolveTwoFactorMethod(deps, account.id) } : {}),
      };
    }

    await clearFailedAttempts(deps, lockout, throttleKey);
    return await completeSignIn(deps, {
      signedIn: body.user,
      token: body.token,
      expiresAt: body.session?.expiresAt,
      playerId,
      timezone: input.timezone,
      meta,
    });
  } catch (error) {
    return rejectSignIn(deps, error, { ...lockout, email, username, throttleKey, meta });
  }
}

async function clearFailedAttempts(
  deps: IdentityDeps,
  { accountLockout, shadowLockout, account, shadow }: SignInLockout,
  throttleKey: string,
) {
  if (accountLockout && account) {
    await clearLockout(deps, account.id);
  }
  if (shadowLockout && shadow) {
    await loginShadowSet(deps, loginShadowKey(throttleKey), CLEARED_LOGIN_SHADOW);
  }
}

async function completeSignIn(
  deps: IdentityDeps,
  {
    signedIn,
    token,
    expiresAt,
    playerId,
    timezone,
    meta: { ip, userAgent },
  }: {
    signedIn: BetterAuthUser;
    token: string;
    expiresAt: string | Date | undefined;
    playerId: string | null;
    timezone: string | undefined;
    meta: ClientMeta;
  },
) {
  await deps.drizzle.db
    .update(session)
    .set({ ipAddress: ip, userAgent })
    .where(eq(session.token, token));
  deps.events.emit('identity.user.login', { userId: signedIn.id, playerId, ip, userAgent });
  deps.events.emit('identity.authentication.succeeded', {
    userId: signedIn.id,
    playerId,
    method: 'password',
    ip,
    userAgent,
  });
  await captureTimezone(deps.playerProvisioning, signedIn.id, timezone);
  const sessionDurationSeconds =
    deps.auth.options.session?.expiresIn ?? SESSION_DURATION_IN_SECONDS;
  return {
    user: toUser(signedIn),
    session: {
      token,
      expiresAt: expiresAt
        ? toIso(expiresAt)
        : new Date(Date.now() + sessionDurationSeconds * 1000).toISOString(),
    },
    security: makeUnlockedSecurityState(deps.options),
  };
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
