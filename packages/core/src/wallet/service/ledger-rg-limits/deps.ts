import type { ExchangeRateReader } from '@openora/core/contracts';
import {
  createLogger,
  type DrizzleDb,
  type DrizzleTx,
  type DrizzleService,
} from '@openora/core/server';
import {
  type ProjectionFreshness,
  type LateAlertClock,
  lateAlertClock,
} from '../shared/assert-fresh.js';

export const rgLimitsLogger = createLogger('wallet:rg-limits');

export type RgLimitsDb = DrizzleDb | DrizzleTx;

export type RgLimitsDeps = {
  drizzle: Pick<DrizzleService, 'db'>;
  rates: ExchangeRateReader | undefined;
  freshness?: ProjectionFreshness;
  lateAlert: LateAlertClock;
};

export function createRgLimitsDeps(
  drizzle: Pick<DrizzleService, 'db'>,
  rates: ExchangeRateReader | undefined,
  freshness?: ProjectionFreshness,
): RgLimitsDeps {
  return { drizzle, rates, freshness, lateAlert: lateAlertClock() };
}
