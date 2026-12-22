import { and, eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type WalletTransaction, walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

export function playerWithdrawal(userId: User['id'], withdrawalId: WalletTransaction['id']) {
  return and(
    eq(walletTransaction.id, withdrawalId),
    eq(walletTransaction.type, 'withdrawal'),
    eq(wallet.userId, userId),
  );
}

export async function getPlayerWithdrawalStatus(
  deps: WalletDeps,
  {
    userId,
    withdrawalId,
  }: {
    userId: User['id'];
    withdrawalId: WalletTransaction['id'];
  },
) {
  const [row] = await deps.drizzle.db
    .select({ status: walletTransaction.status })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(playerWithdrawal(userId, withdrawalId));
  return row?.status ?? null;
}
