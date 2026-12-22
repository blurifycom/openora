import {
  type SportsbookConfirmArgs,
  type SportsbookLedgerOutcome,
  SportsbookConfirmArgsSchema,
} from '@openora/core/contracts';
import type { LedgerDeps } from './bet.types.js';
import { confirmOnce } from './confirm-once.js';
import { parseRequest } from './parse-request.js';
import { providerRequest } from './provider-request.js';
import { runLedgerOp } from './run-ledger-op.js';

export async function confirmBet(
  deps: LedgerDeps,
  input: SportsbookConfirmArgs,
): Promise<SportsbookLedgerOutcome> {
  return runLedgerOp(deps, async () =>
    confirmOnce(deps, providerRequest(parseRequest(SportsbookConfirmArgsSchema, input))),
  );
}
