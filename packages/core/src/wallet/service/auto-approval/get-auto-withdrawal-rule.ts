import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { AutoWithdrawalRule } from '../../contract/index.js';
import {
  type AutoWithdrawalRule as AutoWithdrawalRuleRow,
  autoWithdrawalRule,
} from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

export function toAutoWithdrawalRuleDto(row: AutoWithdrawalRuleRow): AutoWithdrawalRule {
  return {
    id: row.id,
    userId: row.userId,
    threshold: row.threshold,
    reason: row.reason,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function getAutoWithdrawalRule(
  deps: WalletDeps,
  userId: User['id'],
): Promise<AutoWithdrawalRule | null> {
  const [row] = await deps.drizzle.db
    .select()
    .from(autoWithdrawalRule)
    .where(eq(autoWithdrawalRule.userId, userId));
  return row ? toAutoWithdrawalRuleDto(row) : null;
}
