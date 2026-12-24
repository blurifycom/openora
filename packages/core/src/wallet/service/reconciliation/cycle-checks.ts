import { sql } from 'drizzle-orm';
import type { PlatformConfig } from '@openora/core/contracts';
import { walletTransaction, type WalletJobRun } from '../../schema/index.js';
import {
  resolveMovedOnWithdrawalFindings,
  resolveFindingsLeftBehind,
} from '../reconciliation-checks/close-findings.js';
import { reconcileDeadLetters } from '../reconciliation-checks/reconcile-dead-letters.js';
import {
  reconcileLedgerRequests,
  reportUnrequestedLedgerMoves,
} from '../reconciliation-checks/reconcile-ledger-requests.js';
import { reconcileOutboxLag } from '../reconciliation-checks/reconcile-outbox-lag.js';
import { reconcileProjection } from '../reconciliation-checks/reconcile-projection.js';
import { reconcileProvider } from '../reconciliation-checks/reconcile-provider.js';
import {
  reconcileStuckSwaps,
  reconcileStuckSweeps,
} from '../reconciliation-checks/reconcile-stuck-swaps.js';
import {
  reconcileStuckWithdrawals,
  reportStuckRequestedWithdrawals,
} from '../reconciliation-checks/reconcile-stuck-withdrawals.js';
import { reportWaitingDeposits } from '../reconciliation-checks/report-waiting-deposits.js';
import type { CycleTally } from './cycle-tally.js';
import type { ReconciliationDeps } from './deps.js';

const DEFAULT_UNKNOWN_AFTER_MINUTES = 60;

export type ReconciliationConfig = NonNullable<
  NonNullable<PlatformConfig['wallet']>['reconciliation']
>;

export type CycleCheck = {
  name: string;
  onFailure: 'abort' | 'continue' | 'fail_after_all';
  run: () => Promise<void>;
};

type CycleWindow = {
  runId: WalletJobRun['runId'];
  since: Date;
  until: Date;
  cfg: ReconciliationConfig;
  tally: CycleTally;
};

export function cycleChecks(deps: ReconciliationDeps, window: CycleWindow): CycleCheck[] {
  return [
    ...providerChecks(deps, window),
    ...stuckChecks(deps, window),
    ...pipelineChecks(deps, window),
  ];
}

function providerChecks(
  deps: ReconciliationDeps,
  { runId, since, until, tally }: CycleWindow,
): CycleCheck[] {
  return deps.paymentProviders.names().map((providerName) => ({
    name: `provider_diff:${providerName}`,
    onFailure: 'fail_after_all',
    run: () => reconcileProvider(deps, { runId, providerName, since, until, tally }),
  }));
}

function stuckChecks(deps: ReconciliationDeps, { runId, cfg, tally }: CycleWindow): CycleCheck[] {
  const { batchSize } = cfg;
  return [
    {
      name: 'moved_on_withdrawal_findings',
      onFailure: 'abort',
      run: async () =>
        tally.add({ withdrawalFindingsClosed: await resolveMovedOnWithdrawalFindings(deps) }),
    },
    {
      name: 'stuck_withdrawals',
      onFailure: 'abort',
      run: () =>
        reconcileStuckWithdrawals(deps, {
          runId,
          stuckAfterMinutes: cfg.stuckAfterMinutes,
          batchSize,
          tally,
        }),
    },
    {
      name: 'stuck_requested_withdrawals',
      onFailure: 'abort',
      run: () => reportStuckRequestedWithdrawals(deps, { runId, batchSize, tally }),
    },
    {
      name: 'waiting_deposits',
      onFailure: 'continue',
      run: () =>
        reportWaitingDeposits(deps, {
          runId,
          waitingAfterMinutes: cfg.stuckAfterMinutes,
          batchSize,
          tally,
        }),
    },
    {
      name: 'settled_swap_findings',
      onFailure: 'abort',
      run: async () =>
        tally.add({
          swapFindingsClosed: await resolveFindingsLeftBehind(deps, {
            kind: 'stuck_swap',
            stillStuck: sql`${walletTransaction.status} = 'processing'`,
            outcome: 'settled_at_desk',
            resolutionNote: 'the desk settled this swap after it was reported',
          }),
        }),
    },
    {
      name: 'stuck_swaps',
      onFailure: 'abort',
      run: () =>
        reconcileStuckSwaps(deps, {
          runId,
          stuckSwapAfterMinutes: cfg.stuckSwapAfterMinutes ?? cfg.stuckAfterMinutes,
          batchSize,
          tally,
        }),
    },
    {
      name: 'stuck_sweeps',
      onFailure: 'abort',
      run: () =>
        reconcileStuckSweeps(deps, {
          runId,
          unknownAfterMinutes:
            deps.platformConfig?.wallet?.sweep?.unknownAfterMinutes ??
            DEFAULT_UNKNOWN_AFTER_MINUTES,
          batchSize,
          tally,
        }),
    },
  ];
}

function pipelineChecks(
  deps: ReconciliationDeps,
  { runId, since, until, cfg, tally }: CycleWindow,
): CycleCheck[] {
  const ledgerWindow = { runId, since, until, batchSize: cfg.batchSize, tally };
  return [
    {
      name: 'ledger_request_mismatch',
      onFailure: 'continue',
      run: () => reconcileLedgerRequests(deps, ledgerWindow),
    },
    {
      name: 'ledger_unrequested_transaction',
      onFailure: 'continue',
      run: () => reportUnrequestedLedgerMoves(deps, ledgerWindow),
    },
    ...deps.projectionChecks.map(
      (check): CycleCheck => ({
        name: check.kind,
        onFailure: 'continue',
        run: () => reconcileProjection(deps, { runId, check, batchSize: cfg.batchSize, tally }),
      }),
    ),
    {
      name: 'outbox_relay_lag',
      onFailure: 'continue',
      run: () =>
        reconcileOutboxLag(deps, { runId, lagAlertMinutes: cfg.outboxLagAlertMinutes, tally }),
    },
    {
      name: 'event_dead_letters',
      onFailure: 'continue',
      run: () =>
        reconcileDeadLetters(deps, { runId, threshold: cfg.deadLetterAlertThreshold, tally }),
    },
  ];
}
