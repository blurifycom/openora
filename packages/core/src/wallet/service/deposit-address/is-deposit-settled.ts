import { and, eq } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { type WalletDepositStatusEvent, walletTransaction } from '../../schema/index.js';
import { isRefundedDeposit } from '../reconciliation-finding/insert-finding.js';

export async function isDepositSettled(
  txn: DrizzleTx,
  providerName: string,
  externalId: WalletDepositStatusEvent['externalId'],
) {
  if (await isRefundedDeposit(txn, providerName, externalId)) {
    return true;
  }
  const [row] = await txn
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.providerName, providerName),
        eq(walletTransaction.providerRefId, externalId),
      ),
    );
  return row !== undefined;
}
