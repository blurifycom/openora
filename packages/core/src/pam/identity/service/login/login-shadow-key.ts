import { DAY_MS } from '@openora/core/contracts';
import { createLogger } from '@openora/core/server';
import type { IdentityDeps } from '../shared/deps.js';

const FAKE_LOGIN_SHADOW_TTL_MS = 7 * DAY_MS;

export type FakeLoginShadow = {
  failedAttempts: number;
  lockoutUntil: string | null;
  lockoutCount: number;
  lastLockoutAt: string | null;
  lastFailedLoginAt: string | null;
};

export function loginShadowKey(email: string): string {
  return `login-shadow:${email}`;
}

const loginShadowLogger = createLogger('login-shadow');

export async function loginShadowGet(
  deps: IdentityDeps,
  key: string,
): Promise<FakeLoginShadow | undefined> {
  if (!deps.cache) {
    return undefined;
  }
  try {
    return await deps.cache.get<FakeLoginShadow>(key);
  } catch (err) {
    loginShadowLogger.warn({ key, err }, 'login shadow cache read failed');
    return undefined;
  }
}

export async function loginShadowSet(
  deps: IdentityDeps,
  key: string,
  value: FakeLoginShadow,
): Promise<void> {
  if (!deps.cache) {
    return;
  }
  try {
    await deps.cache.set(key, value, { ttlMs: FAKE_LOGIN_SHADOW_TTL_MS });
  } catch (err) {
    loginShadowLogger.warn({ key, err }, 'login shadow cache write failed');
  }
}
