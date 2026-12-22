import { makeCacheShadow } from '../shared/make-cache-shadow.js';

type FakeOtpShadow = { createdAt: number; failedAttempts: number };

export function phoneOtpShadowKey(phone: string): string {
  return `phone-otp-shadow:${phone}`;
}

export const { get: phoneShadowGet, set: phoneShadowSet } = makeCacheShadow<FakeOtpShadow>(
  'phone-otp-shadow',
  'phone-otp shadow',
);
