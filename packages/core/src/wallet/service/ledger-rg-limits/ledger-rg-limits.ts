import type { ExchangeRateReader, RgLimitLedgerPort, RgLimitsPort } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { createLedgerRgLimits } from './create-ledger-rg-limits.js';

export function ledgerRgLimits(
  db: DrizzleService['db'],
  rates?: ExchangeRateReader,
): RgLimitLedgerPort & RgLimitsPort {
  return createLedgerRgLimits({ db }, rates);
}
