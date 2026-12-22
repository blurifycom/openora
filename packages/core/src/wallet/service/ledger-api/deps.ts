import type {
  WalletCommands,
  IdentityReader,
  GamingCommands,
  SportsbookLedger,
  LedgerApiV1,
} from '@openora/core/contracts';
import { createLogger, type DrizzleService, type EventBus } from '@openora/core/server';

export const ledgerApiLogger = createLogger('wallet:ledger-api');

export type LedgerApiDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  walletCommands: WalletCommands;
  identityReader: IdentityReader;
  gamingCommands: () => GamingCommands;
  sportsbookLedger: () => SportsbookLedger;
};

export type LedgerApiContext = {
  deps: LedgerApiDeps;
  sportsbook: LedgerApiV1['sportsbook'];
};

export function createLedgerDeps(deps: LedgerApiDeps): LedgerApiContext {
  return {
    deps,
    sportsbook: {
      reserve: (args) => deps.sportsbookLedger().reserve(args),
      confirm: (args) => deps.sportsbookLedger().confirm(args),
      cancel: (args) => deps.sportsbookLedger().cancel(args),
      settle: (args) => deps.sportsbookLedger().settle(args),
      reopen: (args) => deps.sportsbookLedger().reopen(args),
    },
  };
}
