import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { autoWithdrawalRule } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

export async function deleteAutoWithdrawalRule(
  deps: WalletDeps,
  userId: User['id'],
): Promise<boolean> {
  const deleted = await deps.drizzle.db
    .delete(autoWithdrawalRule)
    .where(eq(autoWithdrawalRule.userId, userId))
    .returning({ id: autoWithdrawalRule.id });
  return deleted.length > 0;
}
