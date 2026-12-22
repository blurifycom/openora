import { eq } from 'drizzle-orm';
import { type DrizzleDb, findOneOrThrow } from '@openora/core/server';
import { type Wallet, wallet } from '../../schema/index.js';
import { WalletNotFoundError } from './shared.errors.js';

export async function openWallet(txn: DrizzleDb, userId: Wallet['userId'], currency: string) {
  const [created] = await txn
    .insert(wallet)
    .values({ userId, currency })
    .onConflictDoNothing({ target: wallet.userId })
    .returning();
  return (
    created ??
    findOneOrThrow(
      await txn.select().from(wallet).where(eq(wallet.userId, userId)),
      new WalletNotFoundError(userId),
    )
  );
}
