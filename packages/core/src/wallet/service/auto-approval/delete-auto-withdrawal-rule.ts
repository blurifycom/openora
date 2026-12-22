import { eq } from 'drizzle-orm';
import type { ClientMeta, User } from '@openora/core/contracts';
import { autoWithdrawalRule } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

export async function deleteAutoWithdrawalRule(
  deps: WalletDeps,
  adminId: User['id'],
  userId: User['id'],
  meta?: ClientMeta,
): Promise<boolean> {
  return deps.drizzle.db.transaction(async (txn) => {
    const [before] = await txn
      .delete(autoWithdrawalRule)
      .where(eq(autoWithdrawalRule.userId, userId))
      .returning({ threshold: autoWithdrawalRule.threshold, reason: autoWithdrawalRule.reason });
    if (!before) {
      return false;
    }
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.auto_withdrawal_rule.deleted',
      resourceType: 'auto_withdrawal_rule',
      resourceId: userId,
      before,
      after: null,
      ...meta,
    });
    return true;
  });
}
