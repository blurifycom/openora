import { MINUTE_MS, DAY_MS } from '@openora/core/contracts';

export const DEFAULT_LOCKOUT_DURATION_MS = 15 * MINUTE_MS;

const LOCKOUT_WINDOW_MS = DAY_MS;

const LOCKOUT_TIER_DURATIONS_MS = [MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS] as const;

export function hasFailedLoginWindowExpired(
  lastFailedLoginAt: Date | null | undefined,
  fallbackLastLockoutAt?: Date | null,
  nowMs = Date.now(),
) {
  const effectiveLastFailedLoginAt = lastFailedLoginAt ?? fallbackLastLockoutAt;
  return (
    effectiveLastFailedLoginAt !== null &&
    effectiveLastFailedLoginAt !== undefined &&
    nowMs - effectiveLastFailedLoginAt.getTime() >= LOCKOUT_WINDOW_MS
  );
}

export function computeLockoutTier({
  lockoutCount,
  lastFailedLoginAt,
  fallbackLastLockoutAt,
  nowMs,
  fallbackDurationMs = DEFAULT_LOCKOUT_DURATION_MS,
}: {
  lockoutCount: number;
  lastFailedLoginAt: Date | null;
  fallbackLastLockoutAt?: Date | null;
  nowMs: number;
  fallbackDurationMs?: number;
}) {
  const effectiveLastFailedLoginAt = lastFailedLoginAt ?? fallbackLastLockoutAt ?? null;
  const withinWindow =
    effectiveLastFailedLoginAt !== null &&
    nowMs - effectiveLastFailedLoginAt.getTime() < LOCKOUT_WINDOW_MS;
  const tier = withinWindow ? lockoutCount + 1 : 1;
  const durationMs = LOCKOUT_TIER_DURATIONS_MS[Math.min(tier - 1, 2)] ?? fallbackDurationMs;
  return { tier, durationMs };
}
