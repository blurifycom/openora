import type { IdentityServiceOptions, LoginSecurityState } from '@openora/core/contracts';

const DEFAULT_MAX_LOGIN_ATTEMPTS = 5;

export function maxLoginAttempts(options: IdentityServiceOptions | undefined) {
  return options?.lockout?.maxAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS;
}

export function isActiveLockout(lockoutUntil: Date | null | undefined, nowMs = Date.now()) {
  return lockoutUntil !== null && lockoutUntil !== undefined && lockoutUntil.getTime() > nowMs;
}

export function makeLoginSecurityState({
  failedLoginAttempts,
  maxAttempts = DEFAULT_MAX_LOGIN_ATTEMPTS,
  lockoutUntil,
  nowMs = Date.now(),
}: {
  failedLoginAttempts: number;
  maxAttempts?: number;
  lockoutUntil: Date | null;
  nowMs?: number;
}): LoginSecurityState {
  const active = isActiveLockout(lockoutUntil, nowMs);
  return {
    attemptsRemaining: active ? 0 : Math.max(maxAttempts - failedLoginAttempts, 0),
    lockoutUntil: active ? (lockoutUntil?.toISOString() ?? null) : null,
  };
}

export function makeUnlockedSecurityState(options: IdentityServiceOptions | undefined) {
  return makeLoginSecurityState({
    failedLoginAttempts: 0,
    maxAttempts: maxLoginAttempts(options),
    lockoutUntil: null,
  });
}
