import { createLogger } from '@openora/core/server';
import { ExchangeRateReaderService } from '../fx/exchange-rate/adapters/exchange-rate-reader.service.js';
import { IdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { PlayEligibilityService } from '../pam/identity/service/play-eligibility.service.js';
import { WalletReaderService } from '../wallet/adapters/wallet-reader.service.js';
import { LedgerPlayEligibilityService } from '../wallet/service/ledger-play-eligibility.service.js';
import { createCasinoLedger } from './casino-ledger-harness.js';
import type { TestDb } from './real-infra.js';

export function rewardDependencies(testDb: TestDb) {
  const { drizzle } = testDb;
  const { grants, audit, events } = createCasinoLedger(testDb);
  return {
    drizzle,
    grants,
    audit,
    events,
    logger: createLogger('gamification-rewards-test'),
    rates: new ExchangeRateReaderService({
      drizzle,
      pivot: 'USD',
      freshTtlMs: 3_600_000,
      hardMaxAgeMs: 3_600_000,
      providerTimeoutMs: 100,
      failureCooldownMs: 100,
    }),
    identity: new IdentityReaderService(drizzle),
    eligibility: new PlayEligibilityService(drizzle),
    ledgerEligibility: new LedgerPlayEligibilityService(drizzle),
    walletReader: new WalletReaderService({ drizzle, pivotCurrency: 'USD' }),
  };
}
