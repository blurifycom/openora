import {
  type SportsbookReserveArgs,
  type SportsbookLedgerOutcome,
  SportsbookReserveArgsSchema,
} from '@openora/core/contracts';
import type { LedgerDeps } from './bet.types.js';
import { parseRequest } from './parse-request.js';
import { providerRequest } from './provider-request.js';
import { reserveOnce } from './reserve-once.js';
import { runLedgerOp } from './run-ledger-op.js';

export async function reserveBet(
  deps: LedgerDeps,
  input: SportsbookReserveArgs,
): Promise<SportsbookLedgerOutcome> {
  return runLedgerOp(deps, async () =>
    reserveOnce(deps, providerRequest(parseRequest(SportsbookReserveArgsSchema, input))),
  );
}
