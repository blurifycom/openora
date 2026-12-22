import type { User } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { AutoWithdrawalRule } from '../../contract/index.js';
import { autoWithdrawalRule } from '../../schema/index.js';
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
  }: {
    userId: User['id'];
    threshold: string;
    reason: string;
    createdBy: string;
  },
): Promise<AutoWithdrawalRule> {
  const row = findOneOrThrow(
    await deps.drizzle.db
      .insert(autoWithdrawalRule)
      .values({ userId, threshold, reason, createdBy })
      .onConflictDoUpdate({
        target: autoWithdrawalRule.userId,
        set: { threshold, reason, createdBy },
      })
      .returning(),
    new WalletNotFoundError(userId),
  );
  return toAutoWithdrawalRuleDto(row);
}
