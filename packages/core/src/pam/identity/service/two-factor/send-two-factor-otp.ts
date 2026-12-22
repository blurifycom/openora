import { ORPCError } from '@orpc/server';
import { MINUTE_MS, type User } from '@openora/core/contracts';
import { type NodeHeaders, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { authApi } from '../shared/auth-api.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { resolvePendingUserId } from './resolve-pending-user-id.js';
import { assertTwoFactorNotLocked } from './assert-two-factor-not-locked.js';
import { twoFactorPendingCookie } from './two-factor-pending-cookie.js';

const SEND_2FA_OTP_RATE_LIMIT = {
  limit: 3,
  windowMs: 5 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export async function sendTwoFactorOtp(
  deps: IdentityDeps,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const headers = nodeHeadersToHeaders(reqHeaders);
  const pendingCookie = await twoFactorPendingCookie(deps, headers);
  const userId =
    (await currentUserId(deps, headers)) ??
    (await resolvePendingUserId(deps.twoFactorLockout, pendingCookie));
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
  }
  await assertRateLimit(deps.limiter, `send2faOtp:${userId}`, SEND_2FA_OTP_RATE_LIMIT);
  await assertTwoFactorNotLocked(deps.twoFactorLockout, userId);
  return { maskedDestination: await sendOtpForCurrentMethod(deps, userId, headers, resHeaders) };
}

export async function sendOtpForCurrentMethod(
  deps: IdentityDeps,
  userId: User['id'],
  headers: Headers,
  resHeaders: Headers,
): Promise<string> {
  const destination = await deps.twoFactorDelivery.describeDestination(userId);
  if (!destination) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'This account does not receive two-factor codes by email or SMS',
    });
  }
  const res = await authApi(deps).sendTwoFactorOTP({ body: {}, headers, asResponse: true });
  await ensureOk(res);
  const failure = deps.twoFactorDelivery.takeFailure(userId);
  if (failure) {
    throw failure;
  }
  forwardCookies(res, resHeaders);
  return destination.masked;
}
