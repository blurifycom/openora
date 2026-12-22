import { sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { creditAndStampBalance } from '../shared/credit-wallet-balance.js';
import type { WalletDeps } from '../shared/deps.js';
import { openWallet } from '../shared/open-wallet.js';
import { resolveRail } from '../shared/payment-adapter-for.js';
import { referenceSnapshot } from '../shared/reference-snapshot.js';
import { PlayerNotFoundError } from '../shared/shared.errors.js';
import { depositHoldReason } from './deposit-hold-reason.js';
import { DepositStillHeldError, DepositAlreadyOnLedgerError } from './deposit.errors.js';
import type { HandDeposit } from './deposit.types.js';

export async function creditDepositByHand(
  deps: WalletDeps,
  txn: DrizzleTx,
  deposit: HandDeposit,
): Promise<{
  transactionId: WalletTransaction['id'];
  userId: User['id'];
  amount: string;
  currency: string;
}> {
  if (!(await deps.identityReader.getPlayerIdByUserId(deposit.userId))) {
    throw new PlayerNotFoundError(deposit.userId);
  }
  const reason = await depositHoldReason(deps, txn, deposit.userId, deposit);
  if (reason !== null) {
    throw new DepositStillHeldError(reason);
  }
  const reference = await referenceSnapshot(deps, txn, {
    userId: deposit.userId,
    amount: deposit.amount,
    currency: deposit.currency,
  });
  const row = await insertHandDeposit(deps, txn, deposit, { ...reference, status: 'completed' });
  await creditAndStampBalance(txn, row.id, row.walletId, deposit.currency, deposit.amount);
  return {
    transactionId: row.id,
    userId: deposit.userId,
    amount: deposit.amount,
    currency: deposit.currency,
  };
}

export async function recordRefundedDeposit(
  deps: WalletDeps,
  txn: DrizzleTx,
  deposit: HandDeposit & { providerRefId: string },
): Promise<WalletTransaction['id']> {
  const row = await insertHandDeposit(deps, txn, deposit, { status: 'refunded' });
  return row.id;
}

async function insertHandDeposit(
  deps: WalletDeps,
  txn: DrizzleTx,
  deposit: HandDeposit,
  values: Partial<typeof walletTransaction.$inferInsert> & {
    status: 'completed' | 'refunded';
  },
): Promise<WalletTransaction> {
  const walletRecord = await openWallet(txn, deposit.userId, deposit.currency);
  const [row] = await txn
    .insert(walletTransaction)
    .values({
      ...values,
      walletId: walletRecord.id,
      type: 'deposit',
      amount: deposit.amount,
      currency: deposit.currency,
      direction: 'credit',
      rail: resolveRail(deps, deposit.currency),
      network: deposit.network,
      providerName: deposit.providerName,
      providerRefId: deposit.providerRefId,
      destinationAddress: deposit.address,
      destinationTag: deposit.tag,
      txHash: deposit.txHash,
      reviewedBy: deposit.adminId,
      reviewedAt: sql`now()`,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    throw new DepositAlreadyOnLedgerError();
  }
  return row;
}
