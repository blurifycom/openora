import { ORPCError } from '@orpc/server';
import { parseCookies } from 'better-auth/cookies';
import { hashPassword } from 'better-auth/crypto';
import type { ClientMeta, LoginInput } from '@openora/core/contracts';
import { isTrustedDevice } from '../device/is-trusted-device.js';
import { withoutTrustDeviceCookie } from '../device/without-trust-device-cookie.js';
import { assertCountryAllowed } from '../eligibility/assert-country-allowed.js';
import { expireSessionToken } from '../session/expire-session-token.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { matchesAudience } from '../shared/matches-audience.js';
import type { BetterAuthUser } from '../shared/to-user.js';
import { NO_ROLE } from './account-role.js';
import { assertLoginNotBlocked } from './assert-login-not-blocked.js';
import type { LoginAccount } from './load-sign-in-lockout.js';

type SignInBody = {
  user?: BetterAuthUser;
  token?: string;
  session?: { expiresAt: string | Date };
  twoFactorRedirect?: boolean;
};

type Credentials = {
  input: LoginInput;
  email: string | undefined;
  account: LoginAccount | undefined;
  isAccountLockHeld: boolean;
  headers: Headers;
  meta: ClientMeta;
};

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

export async function withoutUntrustedDeviceCookie(
  deps: IdentityDeps,
  { account, headers, meta }: Pick<Credentials, 'account' | 'headers' | 'meta'>,
) {
  if (!account || !hasTrustDeviceCookie(headers)) {
    return headers;
  }
  const trusted =
    !account.requireTwoFactorOnLogin &&
    (await isTrustedDevice(deps.trustedDevices, account.id, meta.userAgent));
  return trusted ? headers : withoutTrustDeviceCookie(headers);
}

function createInvalidCredentialsError() {
  return new ORPCError('UNAUTHORIZED', {
    message: 'Invalid email or password',
    data: { code: 'INVALID_EMAIL_OR_PASSWORD' },
  });
}

export async function authenticateSignIn(deps: IdentityDeps, credentials: Credentials) {
  const { input, email, account, isAccountLockHeld, headers, meta } = credentials;
  if (email === undefined || isAccountLockHeld) {
    await hashPassword(input.password);
    throw createInvalidCredentialsError();
  }
  const authResponse = await deps.auth.api.signInEmail({
    body: { email, password: input.password, rememberMe: input.rememberMe },
    headers,
    asResponse: true,
  });
  await ensureOk(authResponse);

  const playerId = account ? await assertLoginNotBlocked(deps, account, meta) : null;
  const body = (await authResponse.json()) as SignInBody;
  const { ip, userAgent } = meta;

  await assertCountryAllowed(deps.geoCheck, account ?? NO_ROLE, ip, async (countryCode) => {
    await expireSessionToken(deps, body.token);
    deps.events.emit('identity.user.login.failed', {
      email,
      reason: 'geo_blocked',
      countryCode,
      ip,
      userAgent,
    });
  });

  if (input.audience && account && !matchesAudience(account.role, input.audience)) {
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

  return { authResponse, body, playerId };
}
