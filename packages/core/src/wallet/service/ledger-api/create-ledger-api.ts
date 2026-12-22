import type { LedgerApiV1 } from '@openora/core/contracts';
import { closeLedgerRound } from './close-ledger-round.js';
import { type LedgerApiDeps, type LedgerDeps, createLedgerDeps } from './deps.js';
import { ledgerBalance } from './ledger-balance.js';
import { ledgerBet } from './ledger-bet.js';
import { ledgerReverse } from './ledger-reverse.js';
import { ledgerWin } from './ledger-win.js';

export function createLedgerApi(input: LedgerApiDeps): LedgerApiV1 {
  const deps: LedgerDeps = createLedgerDeps(input);
  return {
    sportsbook: deps.sportsbook,
    bet: (...args) => ledgerBet(deps, ...args),
    win: (...args) => ledgerWin(deps, ...args),
    reverse: (...args) => ledgerReverse(deps, ...args),
    closeRound: (...args) => closeLedgerRound(deps, ...args),
    balance: (...args) => ledgerBalance(deps, ...args),
  };
}
