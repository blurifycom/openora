import { and, eq, desc } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { HOUR_MS } from '@openora/core/contracts';
import { errorMessage, foldAsync, type DrizzleTx } from '@openora/core/server';
import { walletJobRun, type WalletJobRun } from '../../schema/index.js';
import { countOpenFindings } from '../reconciliation-checks/file-and-alert.js';
import { JOB_NAME, claimRun, finishRun } from './claim-run.js';
import { type CycleCheck, type ReconciliationConfig, cycleChecks } from './cycle-checks.js';
import { type CycleCounts, type CycleTally, createCycleTally } from './cycle-tally.js';
import { type ReconciliationDeps, reconciliationLogger } from './deps.js';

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

type ClaimedRun = {
  runId: WalletJobRun['runId'];
  jobRunId: WalletJobRun['id'];
  cfg: ReconciliationConfig | undefined;
  tally: CycleTally;
};

export async function runReconciliationCycle(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'] = randomUUID(),
): Promise<{ runId: WalletJobRun['runId'] } | null> {
  const jobRunId = await claimRun(deps, runId);
  if (!jobRunId) {
    return null;
  }

  const cfg = deps.platformConfig?.wallet?.reconciliation;
  const run = { runId, jobRunId, cfg, tally: createCycleTally() };
  const openFindings = await completeCycle(deps, run).catch(async (err: unknown) => {
    await failCycle(deps, run, err);
    throw err;
  });

  if (cfg && openFindings > cfg.alertThreshold) {
    reconciliationLogger.error(
      { runId, openFindings, threshold: cfg.alertThreshold },
      'wallet reconciliation: open findings exceed threshold',
    );
  }

  return { runId };
}

async function completeCycle(
  deps: ReconciliationDeps,
  { runId, jobRunId, cfg, tally }: ClaimedRun,
): Promise<number> {
  const status = cfg ? 'completed' : 'skipped';
  if (cfg) {
    await runCycleChecks(deps, { runId, cfg, tally });
  }

  const openFindings = await countOpenFindings(deps);
  await deps.drizzle.db.transaction(async (txn) => {
    const counts = tally.read();
    await finishRun(deps, { jobRunId, status, summary: { ...counts, openFindings } }, txn);
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: cfg ? 'wallet.reconciliation_run.completed' : 'wallet.reconciliation_run.skipped',
      resourceType: 'wallet_job_run',
      resourceId: runId,
      after: { runId, ...counts, openFindings },
    });
    if (cfg) {
      await alertIfDue(deps, txn, {
        runId,
        threshold: cfg.alertThreshold,
        openFindings,
        counts,
      });
    }
  });
  return openFindings;
}

async function runCycleChecks(
  deps: ReconciliationDeps,
  {
    runId,
    cfg,
    tally,
  }: { runId: WalletJobRun['runId']; cfg: ReconciliationConfig; tally: CycleTally },
): Promise<void> {
  const until = new Date();
  const { since, unreconciledHours } = await resolveWindow(deps, until, cfg.lookbackHours);
  tally.add({ unreconciledHours });
  if (unreconciledHours > 0) {
    reconciliationLogger.error(
      { runId, unreconciledHours, since },
      'wallet reconciliation: catch-up window capped, an earlier span stays unreconciled',
    );
  }

  const deferredFailure = await foldAsync(cycleChecks(deps, { runId, since, until, cfg, tally }), {
    seed: undefined as unknown,
    step: async (failure, check) => {
      const next = await runCheck(check, { runId, tally });
      return failure ?? next;
    },
  });
  if (deferredFailure !== undefined) {
    throw deferredFailure;
  }
}

async function runCheck(
  { name, onFailure, run }: CycleCheck,
  { runId, tally }: { runId: WalletJobRun['runId']; tally: CycleTally },
): Promise<unknown> {
  if (onFailure === 'abort') {
    await run();
    return undefined;
  }
  try {
    await run();
    return undefined;
  } catch (err) {
    tally.noteFailure(name, { err, runId });
    return onFailure === 'fail_after_all' ? err : undefined;
  }
}

async function failCycle(
  deps: ReconciliationDeps,
  { runId, jobRunId, cfg, tally }: ClaimedRun,
  err: unknown,
): Promise<void> {
  const counts = tally.read();
  await finishRun(deps, {
    jobRunId,
    status: 'failed',
    summary: { ...counts, error: errorMessage(err) },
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
      alertIfDue(deps, txn, {
        runId,
        threshold: cfg.alertThreshold,
        openFindings: await countOpenFindings(deps, txn),
        counts,
      }),
    );
  }
}

async function alertIfDue(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  {
    runId,
    threshold,
    openFindings,
    counts: { failedChecks, projectionRepairsDeferred },
  }: {
    runId: WalletJobRun['runId'];
    threshold: number;
    openFindings: number;
    counts: CycleCounts;
  },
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
