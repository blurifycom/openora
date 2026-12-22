import {
  MINUTE_MS,
  type VerifyPasswordResetOtpInput,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import { assertRateLimit } from '@openora/core/server';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';

const PASSWORD_RESET_VERIFY_RATE_LIMIT = {
  limit: 5,
  windowMs: 5 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export async function verifyPasswordResetOtp(
  deps: IdentityDeps,
  input: VerifyPasswordResetOtpInput,
) {
  const email = input.email.toLowerCase();
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.PASSWORD_RESET_VERIFY, email),
    PASSWORD_RESET_VERIFY_RATE_LIMIT,
  );
  const res = await authApi(deps).checkVerificationOTP({
    body: { email, type: 'forget-password', otp: input.otp },
    headers: new Headers(),
    asResponse: true,
  });
  await ensureOk(res, { genericMessage: 'Invalid or expired verification code' });
  return SUCCESS;
}
