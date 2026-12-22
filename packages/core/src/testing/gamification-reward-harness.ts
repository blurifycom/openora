import { createLogger } from '@openora/core/server';
import { usdPivotRates } from './exchange-rates.js';
import { IdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { PlayEligibilityService } from '../pam/identity/service/eligibility/play-eligibility.service.js';
import { createWalletReader } from '../wallet/service/reader/create-wallet-reader.js';
import { createLedgerPlayEligibility } from '../wallet/service/ledger-play-eligibility/create-ledger-play-eligibility.js';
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
    rates: usdPivotRates(drizzle),
    identity: new IdentityReaderService(drizzle),
    eligibility: new PlayEligibilityService(drizzle),
    ledgerEligibility: createLedgerPlayEligibility(drizzle),
    walletReader: createWalletReader({ drizzle, pivotCurrency: 'USD' }),
  };
}
