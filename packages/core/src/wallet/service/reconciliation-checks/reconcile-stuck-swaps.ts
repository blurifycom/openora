import { sql, and, eq, lt, asc, inArray } from 'drizzle-orm';
import { MINUTE_MS } from '@openora/core/contracts';
import {
  type WalletJobRun,
  walletReconciliationFinding,
  walletTransaction,
  walletCustodySweep,
} from '../../schema/index.js';
import { SWAP_DESK_PROVIDER_LABEL } from '../ledger-invariant/ledger-after.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import type { ReconciliationDeps } from '../reconciliation/deps.js';

export async function reconcileStuckSwaps(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  stuckSwapAfterMinutes: number,
  batchSize: number,
  counts: { stuckSwaps: number },
): Promise<void> {
  const cutoff = new Date(Date.now() - stuckSwapAfterMinutes * MINUTE_MS);
  const alreadyReported = sql<boolean>`EXISTS (
      SELECT 1 FROM ${walletReconciliationFinding}
      WHERE ${walletReconciliationFinding.kind} = 'stuck_swap'
        AND ${walletReconciliationFinding.providerName}
            = coalesce(${walletTransaction.providerName}, ${SWAP_DESK_PROVIDER_LABEL})
        AND ${walletReconciliationFinding.externalId}
            = coalesce(${walletTransaction.providerRefId}, ${walletTransaction.id}::text)
    )`;
  const stuck = await deps.drizzle.db
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.status, 'processing'),
        eq(walletTransaction.type, 'swap_out'),
        lt(walletTransaction.createdAt, cutoff),
      ),
    )
    .orderBy(asc(alreadyReported), asc(walletTransaction.createdAt))
    .limit(batchSize);

  for (const tx of stuck) {
    counts.stuckSwaps += 1;
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId,
        providerName: tx.providerName ?? SWAP_DESK_PROVIDER_LABEL,
        kind: 'stuck_swap',
        currency: tx.currency,
        amount: tx.amount,
        transactionId: tx.id,
        externalId: tx.providerRefId ?? tx.id,
        detail: `swap_out ${tx.id} has been processing since ${tx.createdAt.toISOString()}`,
      },
      deps.audit,
    );
  }
}

export async function reconcileStuckSweeps(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  unknownAfterMinutes: number,
  batchSize: number,
  counts: { stuckSweeps: number },
): Promise<void> {
  const cutoff = new Date(Date.now() - unknownAfterMinutes * MINUTE_MS);
  const alreadyReportedSweep = sql<boolean>`EXISTS (
      SELECT 1 FROM ${walletReconciliationFinding}
      WHERE ${walletReconciliationFinding.kind} = 'stuck_sweep'
        AND ${walletReconciliationFinding.providerName} = ${walletCustodySweep.providerName}
        AND ${walletReconciliationFinding.externalId}
            = coalesce(${walletCustodySweep.externalId}, ${walletCustodySweep.id}::text)
    )`;
  const stuck = await deps.drizzle.db
    .select()
    .from(walletCustodySweep)
    .where(
      and(
        inArray(walletCustodySweep.status, ['pending', 'unknown']),
        lt(walletCustodySweep.createdAt, cutoff),
      ),
    )
    .orderBy(asc(alreadyReportedSweep), asc(walletCustodySweep.createdAt))
    .limit(batchSize);

  for (const sweep of stuck) {
    counts.stuckSweeps += 1;
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId,
        providerName: sweep.providerName,
        kind: 'stuck_sweep',
        currency: sweep.currency,
        network: sweep.network,
        amount: sweep.amount,
        txHash: sweep.txHash,
        externalId: sweep.externalId ?? sweep.id,
        detail: `custody sweep ${sweep.id} has been ${sweep.status} since ${sweep.updatedAt.toISOString()}`,
      },
      deps.audit,
    );
  }
}
