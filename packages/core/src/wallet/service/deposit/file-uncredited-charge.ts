import { eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import {
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';

export async function fileUncreditedCharge(
  deps: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  {
    id,
    amount,
    currency,
    externalId,
  }: Pick<WalletTransaction, 'id' | 'amount' | 'currency'> & {
    externalId: NonNullable<WalletTransaction['providerRefId']>;
  },
): Promise<TransactionResult> {
  const [row] = await txn
    .select({ status: walletTransaction.status })
    .from(walletTransaction)
    .where(eq(walletTransaction.id, id));
  const status = row?.status ?? 'failed';
  walletLogger.error(
    { transactionId: id, externalId, status },
    'deposit charged by the provider but not credited, its ledger row was no longer pending',
  );
  await recordReconciliationFindingInTransaction(
    txn,
    {
      runId: OUT_OF_CYCLE_RUN_ID,
      kind: 'missing_deposit',
      providerName: DEFAULT_PAYMENT_PROVIDER,
      amount,
      currency,
      externalId,
      transactionId: id,
      detail: `the provider charged this deposit while its ledger row ${id} was already ${status}`,
    },
    deps.audit,
  );
  return { transactionId: id, status };
}
