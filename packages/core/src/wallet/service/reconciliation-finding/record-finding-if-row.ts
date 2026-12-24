import { eq } from 'drizzle-orm';
import type { WalletTransaction, WalletReconciliationFindingRow } from '../../schema/index.js';
import { walletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { fillUnreadableFinding } from './fill-unreadable-finding.js';
import type { ReconciliationFindingInput } from './finding-values.js';
import { lockVendorDeposit } from './insert-finding.js';
import { recordReconciliationFindingInTransaction } from './record-reconciliation-finding.js';

export async function recordFindingIfRow(
  { drizzle, audit }: Pick<WalletDeps, 'drizzle' | 'audit'>,
  finding: ReconciliationFindingInput & {
    externalId: NonNullable<WalletReconciliationFindingRow['externalId']>;
    transactionId: WalletTransaction['id'];
  },
  matches: (row: Pick<WalletTransaction, 'status'>) => boolean,
): Promise<boolean> {
  return drizzle.db.transaction(async (txn) => {
    await lockVendorDeposit(txn, finding.providerName, finding.externalId);
    const [row] = await txn
      .select({ status: walletTransaction.status })
      .from(walletTransaction)
      .where(eq(walletTransaction.id, finding.transactionId));
    if (!row || !matches(row)) {
      return false;
    }
    const filed = await recordReconciliationFindingInTransaction(txn, finding, audit);
    if (!filed) {
      await fillUnreadableFinding(txn, finding, audit);
    }
    return filed;
  });
}
