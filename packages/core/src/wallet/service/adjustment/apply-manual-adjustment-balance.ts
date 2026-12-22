import type { DrizzleTx } from '@openora/core/server';
import type { ManualAdjustmentDirection } from '../../contract/index.js';
import type { WalletTransaction } from '../../schema/index.js';
import { creditWalletBalance } from '../shared/credit-wallet-balance.js';
import { debitWalletBalance } from '../shared/debit-wallet-balance.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import { InsufficientBalanceError } from '../shared/shared.errors.js';

export async function applyManualAdjustmentBalance(
  txn: DrizzleTx,
  {
    walletId,
    currency,
    amount,
    direction,
  }: Pick<WalletTransaction, 'walletId' | 'currency' | 'amount'> & {
    direction: ManualAdjustmentDirection;
  },
) {
  const [balance] =
    direction === 'credit'
      ? await creditWalletBalance(txn, walletId, currency, amount)
      : await debitWalletBalance(txn, walletId, currency, amount);
  if (!balance) {
    throw new InsufficientBalanceError(await readWalletBalance(txn, walletId, currency), amount);
  }
  return balance;
}
