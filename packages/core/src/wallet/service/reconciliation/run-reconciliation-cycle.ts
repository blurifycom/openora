import { and, eq, desc, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { HOUR_MS } from '@openora/core/contracts';
import { errorMessage, type DrizzleTx } from '@openora/core/server';
import { walletJobRun, type WalletJobRun, walletTransaction } from '../../schema/index.js';
import {
  resolveMovedOnWithdrawalFindings,
  resolveFindingsLeftBehind,
} from '../reconciliation-checks/close-findings.js';
import { countOpenFindings } from '../reconciliation-checks/file-and-alert.js';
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
import { JOB_NAME, claimRun, finishRun } from './claim-run.js';
import { type ReconciliationDeps, reconciliationLogger } from './deps.js';
import { noteFailure } from './note-failure.js';

const DEFAULT_UNKNOWN_AFTER_MINUTES = 60;

export const DEFAULT_BATCH_SIZE = 200;

const MAX_CATCH_UP_MULTIPLE = 7;

async function resolveWindow(
  deps: ReconciliationDeps,
  until: Date,
  lookbackHours: number,
): Promise<{ since: Date; unreconciledHours: number }> {
  const lookbackStart = new Date(until.getTime() - lookbackHours * HOUR_MS);
  const [last] = await deps.drizzle.db
    .select({ finishedAt: walletJobRun.finishedAt })
    .from(walletJobRun)
    .where(and(eq(walletJobRun.jobName, JOB_NAME), eq(walletJobRun.status, 'completed')))
    .orderBy(desc(walletJobRun.finishedAt))
    .limit(1);

  const anchor = last?.finishedAt;
  if (!anchor || anchor >= lookbackStart) {
    return { since: lookbackStart, unreconciledHours: 0 };
  }

  const floor = new Date(until.getTime() - lookbackHours * MAX_CATCH_UP_MULTIPLE * HOUR_MS);
  const since = anchor < floor ? floor : anchor;
  return {
    since,
    unreconciledHours: Math.round((since.getTime() - anchor.getTime()) / HOUR_MS),
  };
}

export async function runReconciliationCycle(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'] = randomUUID(),
): Promise<{ runId: WalletJobRun['runId'] } | null> {
  const jobRunId = await claimRun(deps, runId);
  if (!jobRunId) {
    return null;
  }

  const counts = {
    missingDeposit: 0,
    currencyMismatch: 0,
    amountMismatch: 0,
    withdrawalsReconciled: 0,
    unknownAtProvider: 0,
    stuckSweeps: 0,
    stuckSwaps: 0,
    stuckWithdrawals: 0,
    swapFindingsClosed: 0,
    withdrawalFindingsClosed: 0,
    ledgerRequestMismatches: 0,
    unrequestedLedgerMoves: 0,
    projectionDrifts: 0,
    projectionFindingsClosed: 0,
    deliveryIncidents: 0,
    failedChecks: [] as string[],
    projectionRepairsDeferred: 0,
    unreconciledHours: 0,
  };

  const cfg = deps.platformConfig?.wallet?.reconciliation;
  const status = cfg ? 'completed' : 'skipped';
  let openFindings: number;
  try {
    if (cfg) {
      const until = new Date();
      const { since, unreconciledHours } = await resolveWindow(deps, until, cfg.lookbackHours);
      counts.unreconciledHours = unreconciledHours;
      if (unreconciledHours > 0) {
        reconciliationLogger.error(
          { runId, unreconciledHours, since },
          'wallet reconciliation: catch-up window capped, an earlier span stays unreconciled',
        );
      }

      let providerFailure: unknown;
      for (const providerName of deps.paymentProviders.names()) {
        try {
          await reconcileProvider(deps, runId, providerName, since, until, counts);
        } catch (err) {
          providerFailure ??= err;
          noteFailure(counts, `provider_diff:${providerName}`, { err, runId });
        }
      }

      counts.withdrawalFindingsClosed += await resolveMovedOnWithdrawalFindings(deps);
      await reconcileStuckWithdrawals(deps, runId, cfg.stuckAfterMinutes, cfg.batchSize, counts);
      await reportStuckRequestedWithdrawals(deps, runId, cfg.batchSize, counts);

      counts.swapFindingsClosed += await resolveFindingsLeftBehind(
        deps,
        'stuck_swap',
        sql`${walletTransaction.status} = 'processing'`,
        'settled_at_desk',
        'the desk settled this swap after it was reported',
      );
      await reconcileStuckSwaps(
        deps,
        runId,
        cfg.stuckSwapAfterMinutes ?? cfg.stuckAfterMinutes,
        cfg.batchSize,
        counts,
      );

      await reconcileStuckSweeps(
        deps,
        runId,
        deps.platformConfig?.wallet?.sweep?.unknownAfterMinutes ?? DEFAULT_UNKNOWN_AFTER_MINUTES,
        cfg.batchSize,
        counts,
      );

      await runCheck(runId, 'ledger_request_mismatch', counts, () =>
        reconcileLedgerRequests(deps, runId, since, until, cfg.batchSize, counts),
      );
      await runCheck(runId, 'ledger_unrequested_transaction', counts, () =>
        reportUnrequestedLedgerMoves(deps, runId, since, until, cfg.batchSize, counts),
      );
      for (const check of deps.projectionChecks) {
        await runCheck(runId, check.kind, counts, () =>
          reconcileProjection(deps, runId, check, cfg.batchSize, counts),
        );
      }
      await runCheck(runId, 'outbox_relay_lag', counts, () =>
        reconcileOutboxLag(deps, runId, cfg.outboxLagAlertMinutes, counts),
      );
      await runCheck(runId, 'event_dead_letters', counts, () =>
        reconcileDeadLetters(deps, runId, cfg.deadLetterAlertThreshold, counts),
      );
      if (providerFailure !== undefined) {
        throw providerFailure;
      }
    }

    openFindings = await countOpenFindings(deps);
    await deps.drizzle.db.transaction(async (txn) => {
      await finishRun(deps, jobRunId, status, { ...counts, openFindings }, txn);
      await deps.audit.recordInTransaction(txn, {
        actorType: 'system',
        action: cfg ? 'wallet.reconciliation_run.completed' : 'wallet.reconciliation_run.skipped',
        resourceType: 'wallet_job_run',
        resourceId: runId,
        after: { runId, ...counts, openFindings },
      });
      if (cfg) {
        await alertIfDue(deps, txn, runId, cfg.alertThreshold, openFindings, counts);
      }
    });
  } catch (err) {
    await finishRun(deps, jobRunId, 'failed', {
      ...counts,
      error: errorMessage(err),
    });
    await deps.audit.record({
      actorType: 'system',
      action: 'wallet.reconciliation_run.failed',
      resourceType: 'wallet_job_run',
      resourceId: runId,
      after: { runId, ...counts },
    });
    if (cfg) {
      await deps.drizzle.db.transaction(async (txn) =>
        alertIfDue(
          deps,
          txn,
          runId,
          cfg.alertThreshold,
          await countOpenFindings(deps, txn),
          counts,
        ),
      );
    }
    throw err;
  }

  if (cfg && openFindings > cfg.alertThreshold) {
    reconciliationLogger.error(
      { runId, openFindings, threshold: cfg.alertThreshold },
      'wallet reconciliation: open findings exceed threshold',
    );
  }

  return { runId };
}

async function alertIfDue(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  runId: WalletJobRun['runId'],
  threshold: number,
  openFindings: number,
  {
    failedChecks,
    projectionRepairsDeferred,
  }: { failedChecks: string[]; projectionRepairsDeferred: number },
): Promise<void> {
  if (openFindings <= threshold && failedChecks.length === 0 && projectionRepairsDeferred === 0) {
    return;
  }
  await deps.events.emitInTransaction(txn, 'wallet.reconciliation.alert', {
    runId,
    openFindings,
    threshold,
    ...(failedChecks.length > 0 && { failedChecks }),
    ...(projectionRepairsDeferred > 0 && { projectionRepairsDeferred }),
  });
}

async function runCheck(
  runId: WalletJobRun['runId'],
  name: string,
  counts: { failedChecks: string[] },
  check: () => Promise<void>,
): Promise<void> {
  try {
    await check();
  } catch (err) {
    noteFailure(counts, name, { err, runId });
  }
}
