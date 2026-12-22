import { usdPivotRates } from './exchange-rates.js';
import { IdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { PlayEligibilityService } from '../pam/identity/service/eligibility/play-eligibility.service.js';
import { createWalletCommands } from '../wallet/service/commands/create-wallet-commands.js';
import { createCasinoLedger } from './casino-ledger-harness.js';
import type { TestDb } from './real-infra.js';

export function competitionDependencies(db: TestDb) {
  const { drizzle } = db;
  const { events, audit } = createCasinoLedger(db);
  const rates = usdPivotRates(drizzle);
  const identity = new IdentityReaderService(drizzle);
  const eligibility = new PlayEligibilityService(drizzle);
  const wallet = createWalletCommands(eligibility, audit, { identityReader: identity });
  return { events, audit, rates, identity, eligibility, wallet };
}
