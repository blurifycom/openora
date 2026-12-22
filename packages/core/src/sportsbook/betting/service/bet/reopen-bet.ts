import {
  type SportsbookReopenArgs,
  type SportsbookLedgerOutcome,
  SportsbookReopenArgsSchema,
} from '@openora/core/contracts';
import type { LedgerDeps } from './bet.types.js';
import { parseRequest } from './parse-request.js';
import { providerRequest } from './provider-request.js';
import { reopenOnce } from './reopen-once.js';
import { runLedgerOp } from './run-ledger-op.js';

export async function reopenBet(
  deps: LedgerDeps,
  input: SportsbookReopenArgs,
): Promise<SportsbookLedgerOutcome> {
  return runLedgerOp(deps, async () =>
    reopenOnce(deps, providerRequest(parseRequest(SportsbookReopenArgsSchema, input))),
  );
}
