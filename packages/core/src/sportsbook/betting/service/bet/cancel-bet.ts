import {
  type SportsbookCancelArgs,
  type SportsbookLedgerOutcome,
  SportsbookCancelArgsSchema,
} from '@openora/core/contracts';
import type { LedgerDeps } from './bet.types.js';
import { cancelOnce } from './cancel-once.js';
import { parseRequest } from './parse-request.js';
import { providerRequest } from './provider-request.js';
import { runLedgerOp } from './run-ledger-op.js';

export async function cancelBet(
  deps: LedgerDeps,
  input: SportsbookCancelArgs,
): Promise<SportsbookLedgerOutcome> {
  return runLedgerOp(deps, async () =>
    cancelOnce(deps, providerRequest(parseRequest(SportsbookCancelArgsSchema, input))),
  );
}
