import type { ClientMeta } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { ReconciliationResolution } from '../../contract/index.js';
import type { WalletReconciliationFinding as WalletReconciliationFindingRow } from '../../schema/index.js';
import { sameAddress } from '../reconciliation-checks/reconcile-deposits.js';
import type { ReconciliationDeps } from './deps.js';
import type { OpenFinding, ResolutionOf, Settlement } from './settlement.js';

export type FindingResolved = OpenFinding & {
  row: WalletReconciliationFindingRow;
  resolution: ReconciliationResolution;
  settlement: Settlement;
  meta?: ClientMeta;
};

export async function recordFindingResolved(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  { finding, adminId, row, resolution, settlement, meta }: FindingResolved,
): Promise<void> {
  const { cleanCheck, filedDrift, settledHeldRow, baseline } = settlement;
  await deps.audit.recordInTransaction(txn, {
    actorId: adminId,
    actorType: 'admin',
    action: 'wallet.reconciliation_finding.resolved',
    resourceType: 'wallet_reconciliation_finding',
    resourceId: row.id,
    before: {
      status: 'open',
      transactionId: finding.transactionId,
      ...(cleanCheck ? { check: cleanCheck } : {}),
      ...(filedDrift ? { filedDrift } : {}),
    },
    after: {
      status: row.status,
      outcome: resolution.outcome,
      transactionId: row.transactionId,
      resolutionNote: row.resolutionNote,
      closedWithdrawalId: settledHeldRow?.type === 'withdrawal' ? settledHeldRow.id : null,
      closedSwapId: settledHeldRow?.type === 'swap_out' ? settledHeldRow.id : null,
      releasedDepositId: settlement.releasedDeposit?.transactionId ?? null,
      creditedDeposit: settlement.creditedDeposit ?? null,
      refundedDepositId: settlement.refundedDepositId ?? null,
      ...(baseline ? { baseline } : {}),
      ...settlement.plainFiling,
      ...(resolution.outcome === 'refunded' ? refundAudit(finding, resolution) : {}),
    },
    ...meta,
  });
}

function refundAudit(
  finding: WalletReconciliationFindingRow,
  resolution: ResolutionOf<'refunded'>,
) {
  return {
    refundAmount: resolution.amount,
    refundCurrency: finding.currency,
    refundTxHash: resolution.txHash,
    refundDestinationAddress: resolution.destinationAddress,
    refundDestinationDiffersFromSource:
      finding.sourceAddress === null
        ? null
        : !sameAddress(finding.sourceAddress, resolution.destinationAddress),
  };
}
