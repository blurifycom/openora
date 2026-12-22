import { createLogger, type DrizzleService } from '@openora/core/server';
import {
  type ProjectionFreshness,
  type LateAlertClock,
  lateAlertClock,
} from '../shared/assert-fresh.js';

export const playEligibilityLogger = createLogger('wallet:play-eligibility');

export type PlayEligibilityDeps = {
  drizzle: Pick<DrizzleService, 'db'>;
  freshness?: ProjectionFreshness;
  lateAlert: LateAlertClock;
};

export function createPlayEligibilityDeps(
  drizzle: Pick<DrizzleService, 'db'>,
  freshness?: ProjectionFreshness,
): PlayEligibilityDeps {
  return { drizzle, freshness, lateAlert: lateAlertClock() };
}
