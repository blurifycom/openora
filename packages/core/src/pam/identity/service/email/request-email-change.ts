import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type { RequestEmailChangeInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { assertFreshReauthentication } from '../two-factor/assert-fresh-reauthentication.js';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { EMAIL_VERIFICATION_RATE_LIMIT } from './send-email-verification.js';

export async function requestEmailChange(
  deps: IdentityDeps,
  input: RequestEmailChangeInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const headers = nodeHeadersToHeaders(reqHeaders);
  const meta = extractClientMeta(reqHeaders);
  const { ip } = meta;
  const userId = await currentUserId(deps, headers);
  await assertRateLimit(
    deps.limiter,
    `change-email:${userId ?? 'anonymous'}`,
    EMAIL_VERIFICATION_RATE_LIMIT,
  );
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  const newEmail = input.newEmail.toLowerCase();
  await assertRateLimit(
    deps.limiter,
    `change-email-target:${userId}:${newEmail}`,
    EMAIL_VERIFICATION_RATE_LIMIT,
  );
  if (ip) {
    await assertRateLimit(deps.limiter, `change-email-ip:${ip}`, EMAIL_VERIFICATION_RATE_LIMIT);
  }
  const [caller] = await deps.drizzle.db
    .select({ twoFactorEnabled: user.twoFactorEnabled })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!caller) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  await assertFreshReauthentication({
    drizzle: deps.drizzle,
    auth: deps.auth,
    twoFactorLockout: deps.twoFactorLockout,
    userId,
    headers,
    currentPassword: input.currentPassword,
    totpCode: input.totpCode,
    twoFactorEnabled: caller.twoFactorEnabled ?? false,
    meta,
  });
  const res = await authApi(deps).requestEmailChangeEmailOTP({
    body: { newEmail: input.newEmail },
    headers,
    asResponse: true,
  });
  await ensureOk(res);
  forwardCookies(res, resHeaders);
  return SUCCESS;
}
