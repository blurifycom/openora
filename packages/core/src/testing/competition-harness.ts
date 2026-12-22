import { usdPivotRates } from './exchange-rates.js';
import { createIdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { createPlayEligibilityService } from '../pam/identity/service/eligibility/play-eligibility.service.js';
import { createWalletCommands } from '../wallet/service/commands/create-wallet-commands.js';
import { createCasinoLedger } from './casino-ledger-harness.js';
import type { TestDb } from './real-infra.js';

export function competitionDependencies(db: TestDb) {
  const { drizzle } = db;
  const { events, audit } = createCasinoLedger(db);
  const rates = usdPivotRates(drizzle);
  const identity = createIdentityReaderService({ drizzle });
  const eligibility = createPlayEligibilityService(drizzle);
  const wallet = createWalletCommands(eligibility, audit, { identityReader: identity });
  return { events, audit, rates, identity, eligibility, wallet };
}
