import type { DrizzleService } from '@openora/core/server';
import { createExchangeRateReaderService } from '../fx/exchange-rate/adapters/exchange-rate-reader.service.js';

export function usdPivotRates(drizzle: DrizzleService) {
  return createExchangeRateReaderService({
    drizzle,
    pivot: 'USD',
    freshTtlMs: 3_600_000,
    hardMaxAgeMs: 3_600_000,
    providerTimeoutMs: 100,
    failureCooldownMs: 100,
  });
}
