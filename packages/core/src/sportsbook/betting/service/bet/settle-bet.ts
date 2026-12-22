import {
  type SportsbookSettleArgs,
  type SportsbookLedgerOutcome,
  SportsbookSettleArgsSchema,
} from '@openora/core/contracts';
import type { LedgerDeps } from './bet.types.js';
import { parseRequest } from './parse-request.js';
import { providerRequest } from './provider-request.js';
import { runLedgerOp } from './run-ledger-op.js';
import { settleOnce } from './settle-once.js';

export async function settleBet(
  deps: LedgerDeps,
  input: SportsbookSettleArgs,
): Promise<SportsbookLedgerOutcome> {
  return runLedgerOp(deps, async () =>
    settleOnce(deps, providerRequest(parseRequest(SportsbookSettleArgsSchema, input))),
  );
}
