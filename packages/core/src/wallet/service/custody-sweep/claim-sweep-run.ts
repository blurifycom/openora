import { and, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type Uuid, MINUTE_MS } from '@openora/core/contracts';
import { errorMessage } from '@openora/core/server';
import { type WalletJobRun, walletJobRun, walletCustodySweep } from '../../schema/index.js';
import { CUSTODY_SWEEP_JOB_NAME } from './custody-sweep-queue.js';
import type { CustodySweepDeps, SweepSummaryCell } from './deps.js';

export async function claimSweepRun(
  deps: CustodySweepDeps,
  requestedRunId: Uuid | undefined,
  staleAfterMinutes: number,
): Promise<{ runId: Uuid; jobRunId: WalletJobRun['id'] } | null> {
  const runId = requestedRunId ?? randomUUID();
  return deps.drizzle.db.transaction(async (txn) => {
    const [inserted] = await txn
      .insert(walletJobRun)
      .values({ jobName: CUSTODY_SWEEP_JOB_NAME, runId })
      .onConflictDoNothing()
      .returning();
    if (inserted) {
      return { runId, jobRunId: inserted.id };
    }

    const [existing] = await txn
      .select()
      .from(walletJobRun)
      .where(and(eq(walletJobRun.jobName, CUSTODY_SWEEP_JOB_NAME), isNull(walletJobRun.finishedAt)))
      .for('update');
    if (!existing) {
      return null;
    }
    const staleMs = staleAfterMinutes * MINUTE_MS;
    if (Date.now() - existing.startedAt.getTime() < staleMs) {
      return null;
    }
    await txn
      .update(walletJobRun)
      .set({ status: 'abandoned', finishedAt: new Date() })
      .where(eq(walletJobRun.id, existing.id));
    const [takenOver] = await txn
      .insert(walletJobRun)
      .values({ jobName: CUSTODY_SWEEP_JOB_NAME, runId })
      .returning();
    if (!takenOver) {
      throw new Error('wallet-custody-sweep: failed to claim run after abandoning a stale one');
    }
    return { runId, jobRunId: takenOver.id };
  });
}

export async function finishSweepRun(
  deps: CustodySweepDeps,
  {
    jobRunId,
    runId,
    summary,
    status = 'completed',
    err,
  }: {
    jobRunId: WalletJobRun['id'];
    runId: Uuid;
    summary: SweepSummaryCell;
    status?: 'completed' | 'failed';
    err?: unknown;
  },
): Promise<void> {
  const error = err === undefined ? {} : { error: errorMessage(err) };
  await deps.drizzle.db.transaction(async (txn) => {
    const moved = await txn
      .select()
      .from(walletCustodySweep)
      .where(and(eq(walletCustodySweep.runId, runId), eq(walletCustodySweep.status, 'processing')));
    await txn
      .update(walletJobRun)
      .set({ finishedAt: new Date(), status, summary: { ...summary.get(), ...error } })
      .where(eq(walletJobRun.id, jobRunId));
    for (const sweep of moved) {
      await deps.audit.recordInTransaction(txn, {
        actorType: 'system',
        action: 'wallet.custody.sweep',
        resourceType: 'wallet_custody_sweep',
        resourceId: sweep.id,
        after: {
          runId,
          userId: sweep.userId,
          providerName: sweep.providerName,
          currency: sweep.currency,
          network: sweep.network,
          amount: sweep.amount,
          estimatedFee: sweep.estimatedFee,
          externalId: sweep.externalId,
          poolRef: sweep.poolRef,
        },
      });
    }
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: 'wallet.custody.sweep_cycle',
      resourceType: 'wallet_job_run',
      resourceId: runId,
      after: { runId, status, ...summary.get(), ...error },
    });
  });
}
