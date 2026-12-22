import { and, eq } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import {
  type WalletDepositStatusEvent,
  type WalletTransaction,
  walletTransaction,
} from '../../schema/index.js';
import { isRefundedDeposit } from '../reconciliation-finding/insert-finding.js';

export async function isDepositSettled(
  txn: DrizzleTx,
  providerName: string,
  externalId: WalletDepositStatusEvent['externalId'],
) {
  if (await isRefundedDeposit(txn, providerName, externalId)) {
    return true;
  }
  const [row] = await findDepositByProviderRef(txn, providerName, externalId);
  return row !== undefined;
}

export function findDepositByProviderRef(
  txn: DrizzleTx,
  providerName: string,
  externalId: NonNullable<WalletTransaction['providerRefId']>,
) {
  return txn
    .select({
      id: walletTransaction.id,
      status: walletTransaction.status,
      reviewReason: walletTransaction.reviewReason,
    })
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.providerName, providerName),
        eq(walletTransaction.providerRefId, externalId),
      ),
    );
}
