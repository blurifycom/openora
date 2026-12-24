import { and, eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER, type User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { isDepositSettled } from '../deposit-address/is-deposit-settled.js';
import { closeDepositFindings } from '../reconciliation-checks/close-findings.js';
import { lockVendorDeposit } from '../reconciliation-finding/insert-finding.js';
import { linkFindingToLedger } from '../reconciliation-finding/link-finding-to-ledger.js';
import { creditAndStampBalance } from '../shared/credit-wallet-balance.js';
import type { WalletDeps } from '../shared/deps.js';
import { depositCompleted } from './announce-deposit-completed.js';
import { fileUncreditedCharge } from './file-uncredited-charge.js';

type Charge = {
  userId: User['id'];
  amount: string;
  currency: string;
  externalId: NonNullable<WalletTransaction['providerRefId']>;
  providerStatus: string;
};

function ledgerStatusOf(providerStatus: string) {
  return providerStatus === 'completed' || providerStatus === 'failed' ? providerStatus : 'pending';
}

export async function settleCharge(
  deps: WalletDeps,
  { id, walletId }: Pick<WalletTransaction, 'id' | 'walletId'>,
  charge: Charge,
): Promise<TransactionResult> {
  const { userId, amount, currency, externalId } = charge;
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  return deps.drizzle.db.transaction(async (txn) => {
    await lockVendorDeposit(txn, DEFAULT_PAYMENT_PROVIDER, externalId);
    if (await isDepositSettled(txn, DEFAULT_PAYMENT_PROVIDER, externalId)) {
      return refuseReusedReference(deps, txn, id, charge);
    }
    const answered = ledgerStatusOf(charge.providerStatus);
    const [settled] = await txn
      .update(walletTransaction)
      .set({ status: answered, providerRefId: externalId })
      .where(and(eq(walletTransaction.id, id), eq(walletTransaction.status, 'pending')))
      .returning({ status: walletTransaction.status });
    if (!settled) {
      return fileUncreditedCharge(deps, txn, { ...charge, id, findingRef: externalId });
    }
    const reference = { providerName: DEFAULT_PAYMENT_PROVIDER, externalId };
    if (settled.status === 'completed') {
      await creditAndStampBalance(txn, id, walletId, currency, amount);
      await depositCompleted(deps, txn, { userId, playerId, amount, currency, transactionId: id });
      await closeDepositFindings(deps, txn, reference);
    } else {
      await linkFindingToLedger(txn, { ...reference, transactionId: id }, deps.audit);
    }
    return { transactionId: id, status: settled.status };
  });
}

async function refuseReusedReference(
  deps: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  id: WalletTransaction['id'],
  charge: Charge,
): Promise<TransactionResult> {
  await txn
    .update(walletTransaction)
    .set({ status: 'failed' })
    .where(and(eq(walletTransaction.id, id), eq(walletTransaction.status, 'pending')));
  return fileUncreditedCharge(deps, txn, { ...charge, id, findingRef: id });
}
