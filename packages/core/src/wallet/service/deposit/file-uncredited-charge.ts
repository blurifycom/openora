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
    providerStatus,
    findingRef,
  }: Pick<WalletTransaction, 'id' | 'amount' | 'currency'> & {
    externalId: NonNullable<WalletTransaction['providerRefId']>;
    providerStatus: string;
    findingRef: string;
  },
): Promise<TransactionResult> {
  const [row] = await txn
    .select({ status: walletTransaction.status })
    .from(walletTransaction)
    .where(eq(walletTransaction.id, id));
  const status = row?.status ?? 'failed';
  if (providerStatus === 'failed') {
    return { transactionId: id, status };
  }
  walletLogger.error(
    { transactionId: id, externalId, status, providerStatus },
    'deposit answered by the provider but not credited to its ledger row',
  );
  await recordReconciliationFindingInTransaction(
    txn,
    {
      runId: OUT_OF_CYCLE_RUN_ID,
      kind: 'missing_deposit',
      providerName: DEFAULT_PAYMENT_PROVIDER,
      amount,
      currency,
      externalId: findingRef,
      transactionId: id,
      detail:
        findingRef === externalId
          ? `the provider answered ${providerStatus} for this deposit while its ledger row ${id} was already ${status}`
          : `the provider answered ${providerStatus} for ledger row ${id} with the id ${externalId}, which was already credited or refunded: check that this one was charged too`,
    },
    deps.audit,
  );
  return { transactionId: id, status };
}
