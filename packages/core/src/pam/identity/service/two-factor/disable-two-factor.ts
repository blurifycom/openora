import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type { Disable2faInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { securityControlsFor } from '../preferences/read-security-controls.js';
import { revokeAllSessions } from '../session/revoke-all-sessions.js';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { revokeAllTrustedDevices } from '../device/revoke-all-trusted-devices.js';
import { resolveChallengeMethod } from './verify-challenge-code.js';
import { assertFreshSecondFactor } from './assert-fresh-second-factor.js';
import { TWO_FACTOR_PASSWORD_RATE_LIMIT } from './enable-two-factor.js';
import { setTwoFactorMethod } from './set-two-factor-method.js';

export async function disableTwoFactor(
  deps: IdentityDeps,
  input: Disable2faInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  const userId = await currentUserId(deps, headers);
  await assertRateLimit(
    deps.limiter,
    `disable2fa:${userId ?? 'anonymous'}`,
    TWO_FACTOR_PASSWORD_RATE_LIMIT,
  );
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
  }
  const controls = await securityControlsFor(deps, userId);
  if (!controls.twoFactorEnabled) {
    throw new ORPCError('UNPROCESSABLE_CONTENT', {
      message: 'Two-factor authentication is not enabled.',
    });
  }
  const stepUpMethod = await assertFreshSecondFactor(deps, {
    userId,
    headers,
    meta: { ip, userAgent },
    password: input.password,
    code: input.code,
    method: input.method,
  });

  const disabledMethod = await resolveChallengeMethod(deps.drizzle, userId);

  const res = await authApi(deps).disableTwoFactor({
    body: { password: input.password },
    headers,
    asResponse: true,
  });
  await ensureOk(res);
  forwardCookies(res, resHeaders);
  await setTwoFactorMethod(deps, userId, null);

  await revokeAllTrustedDevices(deps.trustedDevices, userId, userId);
  await revokeAllSessions(deps.sessions, userId, userId, { ip, userAgent });
  await deps.drizzle.db
    .update(user)
    .set({ requireTwoFactorOnLogin: false })
    .where(eq(user.id, userId));

  deps.events.emit('identity.2fa.disabled', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    method: disabledMethod,
    stepUpMethod,
    ip,
    userAgent,
  });
  return SUCCESS;
}
