import { makeCacheShadow } from '../shared/make-cache-shadow.js';

export type FakeLoginShadow = {
  failedAttempts: number;
  lockoutUntil: string | null;
  lockoutCount: number;
  lastLockoutAt: string | null;
  lastFailedLoginAt: string | null;
};

export const CLEARED_LOGIN_SHADOW: FakeLoginShadow = {
  failedAttempts: 0,
  lockoutUntil: null,
  lockoutCount: 0,
  lastLockoutAt: null,
  lastFailedLoginAt: null,
};

export function loginShadowKey(email: string): string {
  return `login-shadow:${email}`;
}

export const { get: loginShadowGet, set: loginShadowSet } = makeCacheShadow<FakeLoginShadow>(
  'login-shadow',
  'login shadow',
);
