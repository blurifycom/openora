import { and, asc, eq, isNotNull, lt, sql } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER, MINUTE_MS } from '@openora/core/contracts';
import {
  type WalletJobRun,
  walletReconciliationFinding,
  walletTransaction,
} from '../../schema/index.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import type { CycleTally } from '../reconciliation/cycle-tally.js';
import type { ReconciliationDeps } from '../reconciliation/deps.js';

export async function reportWaitingDeposits(
  deps: ReconciliationDeps,
  {
    runId,
    waitingAfterMinutes,
    batchSize,
    tally,
  }: {
    runId: WalletJobRun['runId'];
    waitingAfterMinutes: number;
    batchSize: number;
    tally: CycleTally;
  },
): Promise<void> {
  const cutoff = new Date(Date.now() - waitingAfterMinutes * MINUTE_MS);
  const alreadyReported = sql<boolean>`EXISTS (
      SELECT 1 FROM ${walletReconciliationFinding}
      WHERE ${walletReconciliationFinding.kind} IN ('missing_deposit', 'unattributed_deposit')
        AND ${walletReconciliationFinding.providerName}
            = coalesce(${walletTransaction.providerName}, ${DEFAULT_PAYMENT_PROVIDER})
        AND ${walletReconciliationFinding.externalId} = ${walletTransaction.providerRefId}
    )`;
  const waiting = await deps.drizzle.db
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.status, 'pending'),
        eq(walletTransaction.type, 'deposit'),
        isNotNull(walletTransaction.providerRefId),
        lt(walletTransaction.createdAt, cutoff),
        sql`NOT ${alreadyReported}`,
      ),
    )
    .orderBy(asc(walletTransaction.createdAt))
    .limit(batchSize);

  for (const tx of waiting) {
    const filed = await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId,
        providerName: tx.providerName ?? DEFAULT_PAYMENT_PROVIDER,
        kind: 'missing_deposit',
        currency: tx.currency,
        network: tx.network,
        amount: tx.amount,
        externalId: tx.providerRefId,
        transactionId: tx.id,
        detail: `the provider has not confirmed this deposit since ${tx.createdAt.toISOString()}, nothing was credited`,
      },
      deps.audit,
    );
    if (filed) {
      tally.add({ waitingDeposits: 1 });
    }
  }
}
