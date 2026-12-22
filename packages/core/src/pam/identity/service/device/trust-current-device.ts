import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type { TrustCurrentDeviceInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { SUCCESS } from '../shared/auth-api.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { UserNotFoundError } from '../shared/shared.errors.js';
import { rememberTrustedDevice } from './remember-trusted-device.js';
import { resolveChallengeMethod } from '../two-factor/verify-challenge-code.js';
import { assertTwoFactorNotLocked } from '../two-factor/assert-two-factor-not-locked.js';
import { recordTwoFactorFailure } from '../two-factor/record-two-factor-failure.js';
import { resetTwoFactorLockout } from '../two-factor/reset-two-factor-lockout.js';
import { verifyUserChallengeCode } from '../two-factor/assert-fresh-second-factor.js';
import { TWO_FACTOR_PASSWORD_RATE_LIMIT } from '../two-factor/enable-two-factor.js';
import { requiresTwoFactorEveryLogin } from '../two-factor/requires-two-factor-every-login.js';
import { withoutTrustDeviceCookie } from './without-trust-device-cookie.js';

function requestCookieHeader(res: globalThis.Response): string {
  return (res.headers.getSetCookie?.() ?? [])
    .map((cookie) => {
      const [pair = ''] = cookie.split(';');
      return pair.trim();
    })
    .filter((pair) => pair.length > 0)
    .join('; ');
}

export async function trustCurrentDevice(
  deps: IdentityDeps,
  input: TrustCurrentDeviceInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  const userId = await currentUserId(deps, headers);
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
  }
  await assertRateLimit(deps.limiter, `trustDevice:${userId}`, TWO_FACTOR_PASSWORD_RATE_LIMIT);
  if (await requiresTwoFactorEveryLogin(deps, userId)) {
    throw new ORPCError('UNPROCESSABLE_CONTENT', {
      message: 'Turn off two-factor on every login before trusting this device.',
    });
  }

  const [account] = await deps.drizzle.db
    .select({ email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!account) {
    throw new UserNotFoundError(userId);
  }

  const signIn = await deps.auth.api.signInEmail({
    body: { email: account.email, password: input.password },
    headers: withoutTrustDeviceCookie(headers),
    asResponse: true,
  });
  await ensureOk(signIn);
  const signInBody = (await signIn.json()) as { twoFactorRedirect?: boolean };
  if (signInBody.twoFactorRedirect !== true) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'Two-factor authentication is not enabled for this account',
    });
  }

  const challengeHeaders = new Headers(headers);
  challengeHeaders.set('cookie', requestCookieHeader(signIn));

  await assertTwoFactorNotLocked(deps.twoFactorLockout, userId);

  const challengeMethod = await resolveChallengeMethod(deps.drizzle, userId);
  if (challengeMethod !== 'totp') {
    throw new ORPCError('CONFLICT', {
      message: 'Trusting this device requires an authenticator app.',
    });
  }
  const verified = await verifyUserChallengeCode(
    deps,
    challengeMethod,
    { code: input.code, trustDevice: true },
    challengeHeaders,
  );
  if (!verified.ok) {
    await recordTwoFactorFailure(deps.twoFactorLockout, userId, challengeMethod, { ip, userAgent });
  }
  await ensureOk(verified);
  await resetTwoFactorLockout(deps.twoFactorLockout, userId);

  forwardCookies(verified, resHeaders);
  await rememberTrustedDevice(deps.trustedDevices, userId, { ip, userAgent });
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  deps.events.emit('identity.2fa.verified', {
    userId,
    playerId,
    method: challengeMethod,
    trustedDevice: true,
    ip,
    userAgent,
  });
  deps.events.emit('identity.authentication.succeeded', {
    userId,
    playerId,
    method: 'totp',
    ip,
    userAgent,
  });
  return SUCCESS;
}
