import { eq } from 'drizzle-orm';
import { wallet, walletBalance, walletTransaction } from '../wallet/schema/index.js';
import type { TestDb } from './real-infra.js';

export async function seedWalletWithBalance(db: TestDb, userId: string, amount: string) {
  return db.drizzle.db.transaction(async (tx) => {
    const [owned] = await tx.insert(wallet).values({ userId, currency: 'USD' }).returning();
    if (!owned) {
      throw new Error('Wallet seed returned no row');
    }
    await tx.insert(walletBalance).values({ walletId: owned.id, currency: 'USD', amount });
    await tx.insert(walletTransaction).values({
      walletId: owned.id,
      type: 'deposit',
      amount,
      currency: 'USD',
      status: 'completed',
    });
    return owned;
  });
}

export async function seedCompletedDeposit(
  db: TestDb,
  userId: string,
  amount: string,
  overrides: Partial<typeof walletTransaction.$inferInsert> = {},
) {
  await db.drizzle.db
    .insert(wallet)
    .values({ userId, currency: 'USD' })
    .onConflictDoNothing()
    .returning();
  const [walletRow] = await db.drizzle.db.select().from(wallet).where(eq(wallet.userId, userId));
  if (!walletRow) {
    throw new Error('seedCompletedDeposit: no wallet row for user');
  }
  await db.drizzle.db.insert(walletTransaction).values({
    walletId: walletRow.id,
    type: 'deposit',
    amount,
    currency: 'USD',
    status: 'completed',
    ...overrides,
  });
}
