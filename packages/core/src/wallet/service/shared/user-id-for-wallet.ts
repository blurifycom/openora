import { eq } from 'drizzle-orm';
import { type DrizzleDb, type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { type Wallet, wallet } from '../../schema/index.js';
import type { WalletDeps } from './deps.js';
import { WalletNotFoundError } from './shared.errors.js';

export async function userIdForWallet(
  deps: WalletDeps,
  walletId: Wallet['id'],
  txn: DrizzleDb | DrizzleTx = deps.drizzle.db,
) {
  const record = findOneOrThrow(
    await txn.select({ userId: wallet.userId }).from(wallet).where(eq(wallet.id, walletId)),
    new WalletNotFoundError(walletId),
  );
  return record.userId;
}
