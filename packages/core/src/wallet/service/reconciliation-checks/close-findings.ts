import { type SQL, sql, and, eq } from 'drizzle-orm';
import type { WalletReconciliationFindingKind } from '@openora/core/contracts';
import { foldAsync, type DrizzleTx } from '@openora/core/server';
import { walletTransaction, walletReconciliationFinding } from '../../schema/index.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';

export async function resolveFindingsLeftBehind(
  deps: ReconciliationDeps,
  {
    kind,
    stillStuck,
    outcome,
    resolutionNote,
  }: {
    kind: WalletReconciliationFindingKind;
    stillStuck: SQL;
    outcome: string;
    resolutionNote: string;
  },
): Promise<number> {
  const left = sql`EXISTS (
      SELECT 1 FROM ${walletTransaction}
      WHERE ${walletTransaction.id} = ${walletReconciliationFinding.transactionId}
        AND NOT (${stillStuck})
    )`;
  try {
    return await deps.drizzle.db.transaction((txn) =>
      closeFindings(deps, txn, { kind, where: left, outcome, resolutionNote }),
    );
  } catch (err) {
    reconciliationLogger.error({ err, kind }, 'reconciliation: closing findings failed');
    return 0;
  }
}

export async function closeFindings(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  {
    kind,
    where,
    outcome,
    resolutionNote,
  }: {
    kind: WalletReconciliationFindingKind;
    where?: SQL;
    outcome: string;
    resolutionNote: string;
  },
): Promise<number> {
  const closed = await txn
    .update(walletReconciliationFinding)
    .set({ status: 'resolved', resolvedAt: new Date(), resolutionNote })
    .where(
      and(
        eq(walletReconciliationFinding.kind, kind),
        eq(walletReconciliationFinding.status, 'open'),
        where,
      ),
    )
    .returning({ id: walletReconciliationFinding.id });

  for (const row of closed) {
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: 'wallet.reconciliation_finding.resolved',
      resourceType: 'wallet_reconciliation_finding',
      resourceId: row.id,
      before: { status: 'open' },
      after: { status: 'resolved', outcome },
    });
  }
  return closed.length;
}

export async function resolveMovedOnWithdrawalFindings(deps: ReconciliationDeps): Promise<number> {
  const processing = sql`${walletTransaction.status} = 'processing'`;
  const stillIn = [
    ['stuck_withdrawal_requested', sql`${walletTransaction.status} IN ('pending', 'on_hold')`],
    ['stuck_withdrawal_approved', sql`${processing} AND ${walletTransaction.providerName} IS NULL`],
    ['stuck_withdrawal_processing', processing],
  ] as const;
  return foldAsync(stillIn, {
    seed: 0,
    step: async (closed, [kind, stillStuck]) =>
      closed +
      (await resolveFindingsLeftBehind(deps, {
        kind,
        stillStuck,
        outcome: 'withdrawal_moved_on',
        resolutionNote: 'the withdrawal left this state after it was reported',
      })),
  });
}
