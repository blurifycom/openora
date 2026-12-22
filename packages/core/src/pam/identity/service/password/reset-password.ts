import {
  MINUTE_MS,
  type ResetPasswordInput,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import { assertRateLimit } from '@openora/core/server';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';

const PASSWORD_RESET_RATE_LIMIT = {
  limit: 5,
  windowMs: 15 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export async function resetPassword(deps: IdentityDeps, input: ResetPasswordInput) {
  const email = input.email.toLowerCase();
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.PASSWORD_RESET, email),
    PASSWORD_RESET_RATE_LIMIT,
  );
  const res = await authApi(deps).resetPasswordEmailOTP({
    body: { email, otp: input.otp, password: input.newPassword },
    headers: new Headers(),
    asResponse: true,
  });
  await ensureOk(res, { genericMessage: 'Invalid or expired verification code' });

  return SUCCESS;
}
