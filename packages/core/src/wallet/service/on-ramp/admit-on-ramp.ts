import {
  MINUTE_MS,
  type User,
  type ClientMeta,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  isPlayRefused,
} from '@openora/core/contracts';
import { assertRateLimit } from '@openora/core/server';
import { assertDepositAdmitted } from '../deposit/assert-deposit-admitted.js';
import type { OnRampDeps } from './deps.js';
import { OnRampRestrictedError, OnRampGeoBlockedError } from './on-ramp.errors.js';

const ON_RAMP_RATE_LIMIT = { limit: 30, windowMs: MINUTE_MS };

export async function admitOnRamp(
  deps: OnRampDeps,
  userId: User['id'],
  meta: ClientMeta,
): Promise<string | null> {
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.ON_RAMP, userId),
    ON_RAMP_RATE_LIMIT,
  );
  if (await isPlayRefused(deps.playEligibility, userId)) {
    throw new OnRampRestrictedError();
  }
  await assertDepositAdmitted(deps.wallet, userId);
  const access = await deps.geoCheck.checkAccess(meta.ip);
  if (!access.allowed) {
    throw new OnRampGeoBlockedError();
  }
  return access.countryCode;
}
