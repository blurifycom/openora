import { DAY_MS } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import { assignedByCountBreachOnly } from '../assignment/assign-player-tag.js';
import { getActiveTagKeys, listActiveHoldersByTagKey } from '../assignment/list-player-tags.js';
import type { TagEvaluationDeps } from './tag-evaluation-deps.js';
import {
  getEnabledRule,
  EVAL_CHUNK_SIZE,
  tryAssignTag,
  tryRemoveTag,
  findLastDepositAts,
  LAST_DEPOSIT_LOOKUP_CHUNK,
  type LastDepositAts,
  tryRemovePlayerTag,
  tryAssignPlayerTag,
  RECENT_DEPOSIT_REASON,
} from './try-assign-tag.js';

type TagHolder = Awaited<ReturnType<typeof listActiveHoldersByTagKey>>[number];

export async function runDailyEvaluation(deps: TagEvaluationDeps) {
  await runInactiveSweep(deps);
  await runDormantHighRollerSweep(deps);
  await runHighRiskResweep(deps);
  await runRecentDepositorSweep(deps);
}

async function runInactiveSweep(deps: TagEvaluationDeps) {
  const rule = await getEnabledRule(deps, 'inactive');
  if (!rule || rule.thresholdDays === null) {
    return;
  }

  const sinceDate = new Date(Date.now() - rule.thresholdDays * DAY_MS);
  const userIds = await deps.identityReader.getPlayerIdsInactiveSince(sinceDate);

  await mapConcurrent(userIds, EVAL_CHUNK_SIZE, (userId) =>
    tryAssignTag(deps, {
      userId,
      tagKey: 'inactive',
      reason: 'no login for configured threshold',
    }),
  );
}

async function runDormantHighRollerSweep(deps: TagEvaluationDeps) {
  const rule = await getEnabledRule(deps, 'dormant_high_roller');
  if (!rule || rule.thresholdDays === null) {
    return;
  }

  const sinceDate = new Date(Date.now() - rule.thresholdDays * DAY_MS);
  const inactiveUserIds = await deps.identityReader.getPlayerIdsInactiveSince(sinceDate);
  const activeTagsByUser = await getActiveTagKeys(deps.tag, inactiveUserIds);

  const highRollerUserIds = inactiveUserIds.filter((userId) =>
    (activeTagsByUser.get(userId) ?? []).includes('high_roller'),
  );

  await mapConcurrent(highRollerUserIds, EVAL_CHUNK_SIZE, (userId) =>
    tryAssignTag(deps, {
      userId,
      tagKey: 'dormant_high_roller',
      reason: 'holds high_roller and inactive for configured threshold',
    }),
  );
}

async function runHighRiskResweep(deps: TagEvaluationDeps) {
  const rule = await getEnabledRule(deps, 'high_risk');
  if (!rule || rule.thresholdDays === null || rule.thresholdCount === null) {
    return;
  }
  const { thresholdDays, thresholdCount } = rule;

  const holders = await listActiveHoldersByTagKey(deps.tag, 'high_risk');
  if (holders.length === 0) {
    return;
  }
  const holderUserIds = holders.map((h) => h.userId);
  const metadataByUser = new Map(holders.map((h) => [h.userId, h.assignMetadata]));

  const countsByUser = deps.walletReader.getWithdrawalCountsInWindow
    ? await deps.walletReader.getWithdrawalCountsInWindow(holderUserIds, thresholdDays)
    : new Map(
        await mapConcurrent(holderUserIds, EVAL_CHUNK_SIZE, async (userId) => {
          const count = await deps.walletReader.getWithdrawalCountInWindow(userId, thresholdDays);
          return [userId, count] as const;
        }),
      );

  await mapConcurrent(holderUserIds, EVAL_CHUNK_SIZE, async (userId) => {
    if (!assignedByCountBreachOnly(metadataByUser.get(userId) ?? null)) {
      return;
    }
    const countInWindow = countsByUser.get(userId) ?? 0;
    if (countInWindow < thresholdCount) {
      await tryRemoveTag(deps, {
        userId,
        tagKey: 'high_risk',
        reason: 'withdrawal frequency dropped below threshold within window',
        onlyIf: assignedByCountBreachOnly,
      });
    }
  });
}

async function runRecentDepositorSweep(deps: TagEvaluationDeps) {
  const rule = await getEnabledRule(deps, 'recent_depositor');
  if (!rule || rule.thresholdDays === null) {
    return;
  }
  const lastDepositAts = findLastDepositAts(deps);
  if (!lastDepositAts) {
    return;
  }
  const cutoff = Date.now() - rule.thresholdDays * DAY_MS;
  const holders = await listActiveHoldersByTagKey(deps.tag, 'recent_depositor');
  for (let start = 0; start < holders.length; start += LAST_DEPOSIT_LOOKUP_CHUNK) {
    const chunk = holders.slice(start, start + LAST_DEPOSIT_LOOKUP_CHUNK);
    await sweepRecentDepositors(deps, chunk, cutoff, lastDepositAts);
  }
}

async function sweepRecentDepositors(
  deps: TagEvaluationDeps,
  holders: readonly TagHolder[],
  cutoff: number,
  lastDepositAts: LastDepositAts,
) {
  const lapsed = await withoutDepositSince(holders, cutoff, lastDepositAts);
  await mapConcurrent(lapsed, EVAL_CHUNK_SIZE, ({ playerId }) =>
    tryRemovePlayerTag(deps, {
      playerId,
      tagKey: 'recent_depositor',
      reason: 'no completed deposit within the configured window',
    }),
  );
  const stillLapsed = new Set(await withoutDepositSince(lapsed, cutoff, lastDepositAts));
  const depositedMeanwhile = lapsed.filter((holder) => !stillLapsed.has(holder));
  await mapConcurrent(depositedMeanwhile, EVAL_CHUNK_SIZE, ({ playerId }) =>
    tryAssignPlayerTag(deps, {
      playerId,
      tagKey: 'recent_depositor',
      reason: RECENT_DEPOSIT_REASON,
    }),
  );
}

async function withoutDepositSince(
  holders: readonly TagHolder[],
  cutoff: number,
  lastDepositAts: LastDepositAts,
): Promise<TagHolder[]> {
  if (holders.length === 0) {
    return [];
  }
  const ats = await lastDepositAts(holders.map((holder) => holder.userId));
  return holders.filter((holder) => (ats.get(holder.userId)?.getTime() ?? 0) < cutoff);
}
