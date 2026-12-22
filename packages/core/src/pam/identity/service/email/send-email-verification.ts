import { eq } from 'drizzle-orm';
import { MINUTE_MS, type ResendEmailVerificationInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';

export const EMAIL_VERIFICATION_RATE_LIMIT = {
  limit: 3,
  windowMs: 15 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export async function sendEmailVerification(
  deps: IdentityDeps,
  input: ResendEmailVerificationInput,
  reqHeaders: NodeHeaders,
) {
  const { ip } = extractClientMeta(reqHeaders);
  const email = input.email.toLowerCase();
  await assertRateLimit(deps.limiter, `email-verify:${email}`, EMAIL_VERIFICATION_RATE_LIMIT);
  if (ip) {
    await assertRateLimit(deps.limiter, `email-verify-ip:${ip}`, EMAIL_VERIFICATION_RATE_LIMIT);
  }
  const [row] = await deps.drizzle.db
    .select({ emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.email, email))
    .limit(1);
  if (row && !row.emailVerified) {
    await authApi(deps).sendVerificationOTP({
      body: { email, type: 'email-verification' },
      headers: nodeHeadersToHeaders(reqHeaders),
      asResponse: true,
    });
  }
  return SUCCESS;
}
