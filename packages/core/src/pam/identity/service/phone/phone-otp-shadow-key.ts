import { DAY_MS } from '@openora/core/contracts';
import { createLogger } from '@openora/core/server';
import type { PhoneLoginDeps } from './phone.types.js';

const FAKE_OTP_SHADOW_TTL_MS = 7 * DAY_MS;

type FakeOtpShadow = { createdAt: number; failedAttempts: number };

export function phoneOtpShadowKey(phone: string): string {
  return `phone-otp-shadow:${phone}`;
}

const logger = createLogger('phone-otp-shadow');

export async function phoneShadowGet(
  deps: PhoneLoginDeps,
  key: string,
): Promise<FakeOtpShadow | undefined> {
  if (!deps.cache) {
    return undefined;
  }
  try {
    return await deps.cache.get<FakeOtpShadow>(key);
  } catch (err) {
    logger.warn({ key, err }, 'phone-otp shadow cache read failed');
    return undefined;
  }
}

export async function phoneShadowSet(
  deps: PhoneLoginDeps,
  key: string,
  value: FakeOtpShadow,
): Promise<void> {
  if (!deps.cache) {
    return;
  }
  try {
    await deps.cache.set(key, value, { ttlMs: FAKE_OTP_SHADOW_TTL_MS });
  } catch (err) {
    logger.warn({ key, err }, 'phone-otp shadow cache write failed');
  }
}
