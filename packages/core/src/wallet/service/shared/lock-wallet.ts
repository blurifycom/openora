import { eq } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { type Wallet, wallet } from '../../schema/index.js';

export async function lockWallet(txn: DrizzleTx, walletId: Wallet['id']): Promise<void> {
  await txn.select({ id: wallet.id }).from(wallet).where(eq(wallet.id, walletId)).for('update');
}
