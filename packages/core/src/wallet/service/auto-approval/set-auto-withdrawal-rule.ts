import { eq } from 'drizzle-orm';
import type { ClientMeta, User } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { AutoWithdrawalRule } from '../../contract/index.js';
import { type AutoWithdrawalRuleRow, autoWithdrawalRule } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { WalletNotFoundError } from '../shared/shared.errors.js';
import { toAutoWithdrawalRuleDto } from './get-auto-withdrawal-rule.js';

export async function setAutoWithdrawalRule(
  deps: WalletDeps,
  {
    userId,
    threshold,
    reason,
    createdBy,
  }: Pick<AutoWithdrawalRuleRow, 'userId' | 'threshold' | 'reason'> & { createdBy: User['id'] },
  meta?: ClientMeta,
): Promise<AutoWithdrawalRule> {
  return deps.drizzle.db.transaction(async (txn) => {
    const [before] = await txn
      .select({ threshold: autoWithdrawalRule.threshold, reason: autoWithdrawalRule.reason })
      .from(autoWithdrawalRule)
      .where(eq(autoWithdrawalRule.userId, userId))
      .for('update');
    const rule = findOneOrThrow(
      await txn
        .insert(autoWithdrawalRule)
        .values({ userId, threshold, reason, createdBy })
        .onConflictDoUpdate({
          target: autoWithdrawalRule.userId,
          set: { threshold, reason, createdBy },
        })
        .returning(),
      new WalletNotFoundError(userId),
    );
    await deps.audit.recordInTransaction(txn, {
      actorId: createdBy,
      actorType: 'admin',
      action: 'wallet.auto_withdrawal_rule.set',
      resourceType: 'auto_withdrawal_rule',
      resourceId: userId,
      before: before ?? null,
      after: { threshold: rule.threshold, reason: rule.reason },
      ...meta,
    });
    return toAutoWithdrawalRuleDto(rule);
  });
}
