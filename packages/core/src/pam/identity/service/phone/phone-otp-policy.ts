import { MINUTE_MS } from '@openora/core/contracts';

export const phoneOtpPolicy = {
  ttlMs: 5 * MINUTE_MS,
  resendCooldownMs: MINUTE_MS,
  maxVerifyAttempts: 5,
} as const;
