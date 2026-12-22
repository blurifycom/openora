import {
  MINUTE_MS,
  type RequestPasswordResetInput,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import { assertRateLimit } from '@openora/core/server';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';

const PASSWORD_RESET_REQUEST_RATE_LIMIT = { limit: 3, windowMs: 15 * MINUTE_MS };

export async function requestPasswordReset(deps: IdentityDeps, input: RequestPasswordResetInput) {
  const email = input.email.toLowerCase();
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.PASSWORD_RESET_REQUEST, email),
    PASSWORD_RESET_REQUEST_RATE_LIMIT,
  );
  await authApi(deps)
    .requestPasswordResetEmailOTP({
      body: { email },
      headers: new Headers(),
      asResponse: true,
    })
    .catch(() => undefined);
  return SUCCESS;
}
