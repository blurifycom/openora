import { DRIZZLE } from '@openora/core/server';
import { IDENTITY_READER, type SportsbookLedger } from '@openora/core/contracts';
import { betsFindTool } from '../contract/index.js';
import type { LedgerDeps } from '../service/bet/bet.types.js';
import { cancelBet } from '../service/bet/cancel-bet.js';
import { confirmBet } from '../service/bet/confirm-bet.js';
import { findBets } from '../service/bet/find-bets.js';
import { reopenBet } from '../service/bet/reopen-bet.js';
import { reserveBet } from '../service/bet/reserve-bet.js';
import { settleBet } from '../service/bet/settle-bet.js';
import { describeSession } from '../service/session/describe-session.js';
import type { SportsbookPluginContext } from './shared.js';

export function makeSportsbookLedger(ledger: LedgerDeps): SportsbookLedger {
  return {
    session: (args) => describeSession(ledger.sessions, args),
    reserve: (args) => reserveBet(ledger, args),
    confirm: (args) => confirmBet(ledger, args),
    cancel: (args) => cancelBet(ledger, args),
    settle: (args) => settleBet(ledger, args),
    reopen: (args) => reopenBet(ledger, args),
  };
}

export function wireBetTools(ctx: SportsbookPluginContext) {
  ctx.mcp.tool(betsFindTool, (c) => {
    const bets = { drizzle: c.get(DRIZZLE), identity: c.get(IDENTITY_READER) };
    return (input) => findBets(bets, input);
  });
}
