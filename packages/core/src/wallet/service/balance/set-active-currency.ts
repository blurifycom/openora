import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { WalletNotFoundError } from '../shared/shared.errors.js';

export async function setActiveCurrency(deps: WalletDeps, userId: User['id'], currency: string) {
  const updated = await deps.drizzle.db
    .update(wallet)
    .set({ currency })
    .where(eq(wallet.userId, userId))
    .returning({ currency: wallet.currency });
  const record = updated[0];
  if (!record) {
    throw new WalletNotFoundError(userId);
  }
  return { activeCurrency: record.currency };
}
