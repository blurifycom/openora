import {
  createCell,
  type SportsbookProviderBetStatus,
  type SportsbookLedgerOutcome,
  SportsbookConfirmArgsSchema,
  SportsbookCancelArgsSchema,
  SportsbookSettleArgsSchema,
  SportsbookReopenArgsSchema,
} from '@openora/core/contracts';
import { foldAsync, type AdminCaller, type DrizzleTx } from '@openora/core/server';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookBetRow } from '../../schema/index.js';
import { fileFinding } from '../shared/file-finding.js';
import { alignmentSteps } from './alignment-steps.js';
import { SportsbookBetChangedError, SportsbookAlignRefusedError } from './bet.errors.js';
import type { AlignDeps, LedgerDeps, LedgerStep, StepHook } from './bet.types.js';
import { findAlignedBet } from './find-aligned-bet.js';
import { cancelOnce } from './cancel-once.js';
import { confirmOnce } from './confirm-once.js';
import { parseRequest } from './parse-request.js';
import { reopenOnce } from './reopen-once.js';
import { runLedgerOp } from './run-ledger-op.js';
import { settleOnce } from './settle-once.js';

function betSnapshot(bet: SportsbookBetRow) {
  return {
    status: bet.status,
    version: bet.version,
    result: bet.result,
    payoutTotal: bet.payoutTotal,
  };
}

async function recordAlignAudit(
  deps: AlignDeps,
  tx: DrizzleTx,
  {
    actor,
    before,
    after,
    step,
    providerStatus,
  }: {
    actor: AdminCaller | null;
    before: SportsbookBetRow;
    after: SportsbookBetRow;
    step: SportsbookTransactionKind | null;
    providerStatus: SportsbookProviderBetStatus;
  },
): Promise<void> {
  await deps.audit.recordInTransaction(tx, {
    actorId: actor?.userId ?? null,
    actorType: actor ? 'admin' : 'system',
    action: 'sportsbook.bet.aligned',
    resourceType: 'sportsbook_bet',
    resourceId: after.id,
    before: betSnapshot(before),
    after: { ...betSnapshot(after), step, providerStatus },
    ip: actor?.ip,
    userAgent: actor?.userAgent,
  });
}

async function applyStep(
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

export async function applyAlignment(
  deps: AlignDeps,
  observedAt: SportsbookBetRow,
  providerStatus: SportsbookProviderBetStatus,
  actor: AdminCaller | null,
): Promise<SportsbookTransactionKind[]> {
  const bet = await findAlignedBet(deps, observedAt.id);
  if (bet.status !== observedAt.status || bet.version !== observedAt.version) {
    throw new SportsbookBetChangedError();
  }
  const { steps, mismatch } = alignmentSteps(bet, providerStatus);

  if (mismatch) {
    await deps.drizzle.db.transaction(async (tx) => {
      await fileFinding(tx, {
        kind: 'provider_mismatch',
        dedupeKey: `provider_mismatch:${bet.id}:v${bet.version}:${providerStatus.status}`,
        provider: bet.provider,
        betId: bet.id,
        userId: bet.userId,
        detail: { betStatus: bet.status, providerStatus },
      });
      if (actor) {
        await recordAlignAudit(deps, tx, {
          actor,
          before: bet,
          after: bet,
          step: null,
          providerStatus,
        });
      }
    });
  }

  const before = createCell(bet);
  return foldAsync(steps, {
    seed: [] as SportsbookTransactionKind[],
    step: async (applied, step) => {
      const outcome = await applyStep(deps.ledger, step, async (tx, after) => {
        await recordAlignAudit(deps, tx, {
          actor,
          before: before.get(),
          after,
          step: step.kind,
          providerStatus,
        });
        before.set(after);
      });
      if (outcome.status === 'refused') {
        throw new SportsbookAlignRefusedError(outcome.reason, applied);
      }
      return outcome.status === 'applied' ? [...applied, step.kind] : applied;
    },
  });
}
