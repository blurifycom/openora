import {
  optionalPort,
  DRIZZLE,
  EVENT_BUS,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import {
  createCell,
  AUDIT_WRITER,
  EXCHANGE_RATE_READER,
  GEO_CHECK_COMMANDS,
  IDENTITY_READER,
  LEDGER_PLAY_ELIGIBILITY,
  SPORTSBOOK_PROVIDER,
  SportsbookProviderNameSchema,
  WAGER_TRACKING,
  WALLET_COMMANDS,
  WALLET_READER,
} from '@openora/core/contracts';
import type { AlignDeps, BetQueryDeps, LedgerDeps } from '../service/bet/bet.types.js';
import type { ConfigDeps } from '../service/config/config.types.js';
import type { DebtDeps } from '../service/debt/debt.types.js';
import type { FindingDeps, ReconcileDeps } from '../service/finding/finding.types.js';
import type { RestrictionDeps } from '../service/restriction/restriction.types.js';
import type { SportsbookSessionDeps } from '../service/session/session.types.js';

export type SportsbookContainer = TypedContainer<CoreTokenCatalog>;

export type SportsbookPluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

type SportsbookServices = {
  align: AlignDeps;
  bets: BetQueryDeps;
  config: ConfigDeps;
  debts: DebtDeps;
  findings: FindingDeps;
  ledger: LedgerDeps;
  reconcile: ReconcileDeps;
  restrictions: RestrictionDeps;
  sessions: SportsbookSessionDeps;
};

function makeSportsbookServices(c: SportsbookContainer): SportsbookServices {
  const drizzle = c.get(DRIZZLE);
  const events = c.get(EVENT_BUS);
  const audit = c.get(AUDIT_WRITER);
  const identity = c.get(IDENTITY_READER);
  const walletReader = c.get(WALLET_READER);
  const provider = optionalPort(c, SPORTSBOOK_PROVIDER);
  if (provider) {
    SportsbookProviderNameSchema.parse(provider.name);
  }
  const wallet = c.get(WALLET_COMMANDS);
  const config = { drizzle, audit };
  const debts = { drizzle, events, audit, identity, wallet, walletReader };
  const sessions = {
    drizzle,
    audit,
    config,
    playEligibility: c.get(LEDGER_PLAY_ELIGIBILITY),
    walletReader,
    geoCheck: optionalPort(c, GEO_CHECK_COMMANDS),
    provider,
  };
  const ledger = {
    drizzle,
    events,
    audit,
    config,
    sessions,
    debts,
    playEligibility: c.get(LEDGER_PLAY_ELIGIBILITY),
    identity,
    wallet,
    walletReader,
    rates: optionalPort(c, EXCHANGE_RATE_READER),
    wagerTracking: optionalPort(c, WAGER_TRACKING),
  };
  const align = { drizzle, ledger, audit, provider };
  return {
    align,
    bets: { drizzle, identity, walletReader },
    config,
    debts,
    findings: { drizzle, audit },
    ledger,
    reconcile: { drizzle, config, align },
    restrictions: { drizzle, events, audit, identity, sessions },
    sessions,
  };
}

export function wireSportsbookServices() {
  const services = createCell<SportsbookServices | null>(null);
  return {
    make: (c: SportsbookContainer) => {
      const built = services.get();
      if (built) {
        return built;
      }
      const made = makeSportsbookServices(c);
      services.set(made);
      return made;
    },
    built: () => services.get(),
  };
}

export type SportsbookWiring = ReturnType<typeof wireSportsbookServices>;
