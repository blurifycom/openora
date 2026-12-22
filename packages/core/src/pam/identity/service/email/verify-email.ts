import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { MINUTE_MS, type VerifyEmailInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user, session } from '../../schema/index.js';
import { captureTimezone } from '../login/capture-timezone.js';
import { NO_ROLE } from '../login/account-role.js';
import { assertLoginNotBlocked } from '../login/assert-login-not-blocked.js';
import { assertCountryAllowed } from '../eligibility/assert-country-allowed.js';
import {
  expireSessionToken,
  SESSION_DURATION_IN_SECONDS,
} from '../session/expire-session-token.js';
import { authApi } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { type BetterAuthUser, toUser } from '../shared/to-user.js';

export const VERIFY_EMAIL_RATE_LIMIT = {
  limit: 5,
  windowMs: 15 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export async function verifyEmail(
  deps: IdentityDeps,
  input: VerifyEmailInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  const email = input.email.toLowerCase();
  await assertRateLimit(deps.limiter, `verify-email:${email}`, VERIFY_EMAIL_RATE_LIMIT);
  if (ip) {
    await assertRateLimit(deps.limiter, `verify-email-ip:${ip}`, VERIFY_EMAIL_RATE_LIMIT);
  }
  const res = await authApi(deps).verifyEmailOTP({
    body: { email, otp: input.otp },
    headers,
    asResponse: true,
  });
  await ensureOk(res, { genericMessage: 'Invalid or expired verification code' });
  const body = (await res.json()) as { token?: string | null; user: BetterAuthUser };

  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(body.user.id);
  deps.events.emit('identity.email.verified', { userId: body.user.id, playerId, ip, userAgent });

  const [account] = await deps.drizzle.db
    .select({
      id: user.id,
      isActive: user.isActive,
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
      twoFactorEnabled: user.twoFactorEnabled,
      role: user.role,
    })
    .from(user)
    .where(eq(user.id, body.user.id))
    .limit(1);
  if (account) {
    await assertLoginNotBlocked(deps, account, { ip, userAgent });
  }
  await assertCountryAllowed(deps.geoCheck, account ?? NO_ROLE, ip, () =>
    expireSessionToken(deps, body.token),
  );
  await captureTimezone(deps.playerProvisioning, body.user.id, input.timezone);

  if (account?.twoFactorEnabled) {
    await expireSessionToken(deps, body.token);
    return { twoFactorRedirect: true as const };
  }

  if (!body.token) {
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Verification did not sign you in' });
  }
  forwardCookies(res, resHeaders);
  await deps.drizzle.db
    .update(session)
    .set({ ipAddress: ip, userAgent })
    .where(eq(session.token, body.token));
  deps.events.emit('identity.user.login', { userId: body.user.id, playerId, ip, userAgent });
  deps.events.emit('identity.authentication.succeeded', {
    userId: body.user.id,
    playerId,
    method: 'email_verification',
    ip,
    userAgent,
  });

  const sessionDurationSeconds =
    deps.auth.options.session?.expiresIn ?? SESSION_DURATION_IN_SECONDS;
  return {
    user: toUser(body.user),
    session: {
      token: body.token,
      expiresAt: new Date(Date.now() + sessionDurationSeconds * 1000).toISOString(),
    },
  };
}
