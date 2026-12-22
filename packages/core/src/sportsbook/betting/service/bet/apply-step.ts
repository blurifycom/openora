import {
  type SportsbookLedgerOutcome,
  SportsbookConfirmArgsSchema,
  SportsbookCancelArgsSchema,
  SportsbookSettleArgsSchema,
  SportsbookReopenArgsSchema,
} from '@openora/core/contracts';
import type { LedgerDeps, LedgerStep, StepHook } from './bet.types.js';
import { cancelOnce } from './cancel-once.js';
import { confirmOnce } from './confirm-once.js';
import { parseRequest } from './parse-request.js';
import { reopenOnce } from './reopen-once.js';
import { runLedgerOp } from './run-ledger-op.js';
import { settleOnce } from './settle-once.js';

export async function applyStep(
  deps: LedgerDeps,
  step: LedgerStep,
  inTx: StepHook,
): Promise<SportsbookLedgerOutcome> {
  switch (step.kind) {
    case 'confirm':
      return runLedgerOp(deps, async () =>
        confirmOnce(deps, parseRequest(SportsbookConfirmArgsSchema, step.args), inTx),
      );
    case 'cancel':
      return runLedgerOp(deps, async () =>
        cancelOnce(deps, parseRequest(SportsbookCancelArgsSchema, step.args), inTx),
      );
    case 'settle':
      return runLedgerOp(deps, async () =>
        settleOnce(deps, parseRequest(SportsbookSettleArgsSchema, step.args), inTx),
      );
    case 'reopen':
      return runLedgerOp(deps, async () =>
        reopenOnce(deps, parseRequest(SportsbookReopenArgsSchema, step.args), inTx),
      );
  }
}
