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
  const { userId } = await assertEmailChangeCaller(deps, {
    headers,
    ip,
    newEmail: input.newEmail,
    keyPrefix: 'change-email',
    rateLimit: EMAIL_VERIFICATION_RATE_LIMIT,
  });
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

export async function assertEmailChangeCaller(
  deps: IdentityDeps,
  {
    headers,
    ip,
    newEmail,
    keyPrefix,
    rateLimit,
  }: {
    headers: Headers;
    ip: string | null;
    newEmail: string;
    keyPrefix: 'change-email' | 'confirm-email-change';
    rateLimit: Parameters<typeof assertRateLimit>[2];
  },
) {
  const userId = await currentUserId(deps, headers);
  await assertRateLimit(deps.limiter, `${keyPrefix}:${userId ?? 'anonymous'}`, rateLimit);
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  const target = newEmail.toLowerCase();
  await assertRateLimit(deps.limiter, `${keyPrefix}-target:${userId}:${target}`, rateLimit);
  if (ip) {
    await assertRateLimit(deps.limiter, `${keyPrefix}-ip:${ip}`, rateLimit);
  }
  return { userId, newEmail: target };
}
