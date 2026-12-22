import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import {
  MINUTE_MS,
  type Enable2faInput,
  type Enable2faResult,
  type User,
  type TwoFactorDeliveryMethod,
} from '@openora/core/contracts';
import { type NodeHeaders, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { authApi } from '../shared/auth-api.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { sendOtpForCurrentMethod } from './send-two-factor-otp.js';
import { setTwoFactorMethod } from './set-two-factor-method.js';

export const TWO_FACTOR_PASSWORD_RATE_LIMIT = { limit: 5, windowMs: 5 * MINUTE_MS };

export async function enableTwoFactor(
  deps: IdentityDeps,
  input: Enable2faInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
): Promise<Enable2faResult> {
  const headers = nodeHeadersToHeaders(reqHeaders);
  const userId = await currentUserId(deps, headers);
  await assertRateLimit(
    deps.limiter,
    `enable2fa:${userId ?? 'anonymous'}`,
    TWO_FACTOR_PASSWORD_RATE_LIMIT,
  );
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
  }
  await assertMethodAvailable(deps, userId, input.method);

  if (await isTwoFactorEnabled(deps, userId)) {
    throw new ORPCError('CONFLICT', {
      message: 'Two-factor authentication is already enabled. Disable it first to change method.',
    });
  }

  const res = await authApi(deps).enableTwoFactor({
    body: { password: input.password },
    headers,
    asResponse: true,
  });
  await ensureOk(res);
  forwardCookies(res, resHeaders);
  const body = (await res.json()) as { totpURI: string; backupCodes: string[] };

  await setTwoFactorMethod(deps, userId, input.method);
  if (input.method === 'app') {
    return { totpUri: body.totpURI, backupCodes: body.backupCodes };
  }

  const masked = await sendOtpForCurrentMethod(deps, userId, headers, resHeaders);
  return { backupCodes: body.backupCodes, maskedDestination: masked };
}

async function assertMethodAvailable(
  deps: IdentityDeps,
  userId: User['id'],
  method: TwoFactorDeliveryMethod,
): Promise<void> {
  if (method === 'app') {
    return;
  }
  const [row] = await deps.drizzle.db
    .select({
      emailVerified: user.emailVerified,
      phoneNumber: user.phoneNumber,
      phoneVerified: user.phoneVerified,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (method === 'email' && !row?.emailVerified) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'Verify your email address before using email for two-factor authentication',
    });
  }
  if (method === 'sms' && (!row?.phoneNumber || !row.phoneVerified)) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'Add and verify a phone number before using SMS for two-factor authentication',
    });
  }
}

async function isTwoFactorEnabled(deps: IdentityDeps, userId: User['id']): Promise<boolean> {
  const [row] = await deps.drizzle.db
    .select({ twoFactorEnabled: user.twoFactorEnabled })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row?.twoFactorEnabled ?? false;
}
