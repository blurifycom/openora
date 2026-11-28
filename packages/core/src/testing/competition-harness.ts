import { ExchangeRateReaderService } from '../fx/exchange-rate/adapters/exchange-rate-reader.service.js';
import { IdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { PlayEligibilityService } from '../pam/identity/service/play-eligibility.service.js';
import { WalletCommandsService } from '../wallet/service/wallet-commands.service.js';
import { createCasinoLedger } from './casino-ledger-harness.js';
import type { TestDb } from './real-infra.js';

export function competitionDependencies(db: TestDb) {
  const { drizzle } = db;
  const { events, audit } = createCasinoLedger(db);
  const rates = new ExchangeRateReaderService({
    drizzle,
    pivot: 'USD',
    freshTtlMs: 3_600_000,
    hardMaxAgeMs: 3_600_000,
    providerTimeoutMs: 100,
    failureCooldownMs: 100,
  });
  const identity = new IdentityReaderService(drizzle);
  const eligibility = new PlayEligibilityService(drizzle);
  const wallet = new WalletCommandsService(eligibility, audit, { identityReader: identity });
  return { events, audit, rates, identity, eligibility, wallet };
}
