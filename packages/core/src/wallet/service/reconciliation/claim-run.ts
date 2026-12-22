import { and, eq, isNull } from 'drizzle-orm';
import { MINUTE_MS, type WalletJobRunStatus } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { type WalletJobRun, walletJobRun } from '../../schema/index.js';
import { type ReconciliationDeps, reconciliationLogger } from './deps.js';

const DEFAULT_STALE_RUN_AFTER_MINUTES = 30;

export const JOB_NAME = 'wallet-reconciliation';

export async function claimRun(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  jobName: string = JOB_NAME,
  staleAfterMinutes: number = deps.platformConfig?.wallet?.reconciliation?.staleRunAfterMinutes ??
    DEFAULT_STALE_RUN_AFTER_MINUTES,
): Promise<WalletJobRun['id'] | null> {
  const claimed = await retryClaim(deps, runId, jobName);
  if (claimed) {
    return claimed;
  }

  const [existing] = await deps.drizzle.db
    .select()
    .from(walletJobRun)
    .where(and(eq(walletJobRun.jobName, jobName), isNull(walletJobRun.finishedAt)));
  if (!existing) {
    return retryClaim(deps, runId, jobName);
  }
  const staleAfterMs = staleAfterMinutes * MINUTE_MS;
  if (existing.startedAt.getTime() >= Date.now() - staleAfterMs) {
    return null;
  }

  const abandoned = await deps.drizzle.db
    .update(walletJobRun)
    .set({ status: 'abandoned', finishedAt: new Date() })
    .where(and(eq(walletJobRun.id, existing.id), isNull(walletJobRun.finishedAt)))
    .returning({ id: walletJobRun.id });
  if (abandoned.length === 0) {
    return null;
  }
  return retryClaim(deps, runId, jobName);
}

async function retryClaim(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  jobName: string,
): Promise<WalletJobRun['id'] | null> {
  const [inserted] = await deps.drizzle.db
    .insert(walletJobRun)
    .values({ jobName, runId })
    .onConflictDoNothing()
    .returning({ id: walletJobRun.id });
  return inserted?.id ?? null;
}

export async function finishRun(
  deps: ReconciliationDeps,
  {
    jobRunId,
    status,
    summary,
  }: {
    jobRunId: WalletJobRun['id'];
    status: WalletJobRunStatus;
    summary: Record<string, unknown>;
  },
  db: DrizzleDb | DrizzleTx = deps.drizzle.db,
): Promise<boolean> {
  const finished = await db
    .update(walletJobRun)
    .set({ finishedAt: new Date(), status, summary })
    .where(and(eq(walletJobRun.id, jobRunId), eq(walletJobRun.status, 'running')))
    .returning({ id: walletJobRun.id });
  if (finished.length === 0) {
    reconciliationLogger.warn(
      { jobRunId, status },
      'wallet job run was taken over as stale before it finished; its abandoned verdict stands',
    );
  }
  return finished.length > 0;
}
