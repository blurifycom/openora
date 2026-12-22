import { domainEventSchemas } from '@openora/core/contracts';
import { moneyToNumber } from '@openora/core/server';
import type { TagEvaluationDeps } from './tag-evaluation-deps.js';
import {
  getEnabledRule,
  findLastDepositAts,
  tryAssignTag,
  RECENT_DEPOSIT_REASON,
  tagEvaluationLogger,
  tryRemoveTag,
} from './try-assign-tag.js';

export async function onDepositCompleted(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['wallet.deposit.completed'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  const { userId, amount } = parsed.data;

  const [highRoller, largeDepositor, recentDepositor] = await Promise.all([
    getEnabledRule(deps, 'high_roller'),
    getEnabledRule(deps, 'large_depositor'),
    getEnabledRule(deps, 'recent_depositor'),
  ]);

  if (recentDepositor && recentDepositor.thresholdDays !== null && findLastDepositAts(deps)) {
    await tryAssignTag(deps, {
      userId,
      tagKey: 'recent_depositor',
      reason: RECENT_DEPOSIT_REASON,
    });
  }

  if (
    largeDepositor &&
    largeDepositor.threshold !== null &&
    moneyToNumber(amount) >= moneyToNumber(largeDepositor.threshold)
  ) {
    await tryAssignTag(deps, {
      userId,
      tagKey: 'large_depositor',
      reason: 'single deposit crossed threshold',
    });
  }

  if (highRoller && highRoller.threshold !== null) {
    const lifetimeDeposit = await deps.walletReader.getLifetimeDeposit(userId);
    if (lifetimeDeposit === null) {
      tagEvaluationLogger.warn(
        { userId },
        'onDepositCompleted: could not price lifetime deposits, skipping high_roller evaluation',
      );
    } else if (moneyToNumber(lifetimeDeposit) >= moneyToNumber(highRoller.threshold)) {
      await tryAssignTag(deps, {
        userId,
        tagKey: 'high_roller',
        reason: 'lifetime deposits crossed threshold',
      });
    } else {
      await tryRemoveTag(deps, {
        userId,
        tagKey: 'high_roller',
        reason: 'lifetime deposits below threshold',
      });
    }
  }
}
