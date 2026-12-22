import { inArray, eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { walletWithdrawalHold, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

export async function isWithdrawalHeld(
  deps: WalletDeps,
  db: DrizzleDb,
  userId: User['id'],
): Promise<boolean> {
  return (await withdrawalHeldUserIds(deps, [userId], db)).has(userId);
}

export async function withdrawalHeldUserIds(
  deps: WalletDeps,
  userIds: readonly User['id'][],
  db: DrizzleDb = deps.drizzle.db,
): Promise<Set<string>> {
  if (userIds.length === 0) {
    return new Set();
  }
  const rows = await db
    .selectDistinct({ userId: walletWithdrawalHold.userId })
    .from(walletWithdrawalHold)
    .where(inArray(walletWithdrawalHold.userId, [...userIds]));
  return new Set(rows.map((r) => r.userId));
}

export async function isWithdrawalHeldLocked(
  deps: WalletDeps,
  txn: DrizzleTx,
  userId: User['id'],
): Promise<boolean> {
  await txn.select({ id: wallet.id }).from(wallet).where(eq(wallet.userId, userId)).for('share');
  return isWithdrawalHeld(deps, txn, userId);
}
