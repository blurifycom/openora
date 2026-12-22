import type { DomainEventPayload, User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { WalletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { addCredit } from '../turnover/add-requirement.js';

export async function depositCompleted(
  deps: WalletDeps,
  txn: DrizzleTx,
  deposit: DomainEventPayload<'wallet.deposit.completed'>,
) {
  await deps.depositBonus?.applyDeposit(txn, {
    userId: deposit.userId,
    amount: deposit.amount,
    currency: deposit.currency,
    transactionId: deposit.transactionId,
  });
  if (deps.turnover) {
    await addCredit(deps.turnover, txn, {
      userId: deposit.userId,
      kind: 'deposit',
      sourceRef: deposit.transactionId,
      currency: deposit.currency,
      amount: deposit.amount,
    });
  }
  await deps.events.emitInTransaction(txn, 'wallet.deposit.completed', deposit);
}

export async function announceDepositCompleted(
  deps: WalletDeps,
  txn: DrizzleTx,
  deposit: {
    userId: User['id'];
    amount: string;
    currency: string;
    transactionId: WalletTransaction['id'];
  },
): Promise<void> {
  await depositCompleted(deps, txn, {
    ...deposit,
    playerId: await deps.identityReader.getPlayerIdByUserId(deposit.userId, txn),
  });
}
