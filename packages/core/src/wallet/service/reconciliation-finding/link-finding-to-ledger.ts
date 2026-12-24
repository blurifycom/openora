import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AuditWritePort } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  type WalletReconciliationFindingRow,
  type WalletTransaction,
  walletReconciliationFinding,
} from '../../schema/index.js';

export async function linkFindingToLedger(
  txn: DrizzleTx,
  {
    providerName,
    externalId,
    transactionId,
  }: {
    providerName: WalletReconciliationFindingRow['providerName'];
    externalId: NonNullable<WalletReconciliationFindingRow['externalId']>;
    transactionId: WalletTransaction['id'];
  },
  audit: AuditWritePort,
): Promise<void> {
  const [linked] = await txn
    .update(walletReconciliationFinding)
    .set({ transactionId })
    .where(
      and(
        inArray(walletReconciliationFinding.kind, ['missing_deposit', 'unattributed_deposit']),
        eq(walletReconciliationFinding.providerName, providerName),
        eq(walletReconciliationFinding.externalId, externalId),
        eq(walletReconciliationFinding.status, 'open'),
        isNull(walletReconciliationFinding.transactionId),
      ),
    )
    .returning({ id: walletReconciliationFinding.id });
  if (!linked) {
    return;
  }
  await audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'wallet.reconciliation_finding.filled',
    resourceType: 'wallet_reconciliation_finding',
    resourceId: linked.id,
    before: { transactionId: null },
    after: { transactionId },
  });
}
