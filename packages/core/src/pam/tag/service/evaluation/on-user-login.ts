import { domainEventSchemas, type User } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import type { TagEvaluationDeps } from './tag-evaluation-deps.js';
import { tryRemoveTag, getEnabledRule, EVAL_CHUNK_SIZE, tryAssignTag } from './try-assign-tag.js';

const MULTI_ACCOUNT_REASON = 'identity signal matched another player account';

const BONUS_ABUSER_REASON = 'multi-account risk rule matched';

export async function onUserLogin(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['identity.user.login'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  const { userId, ip } = parsed.data;
  await onAuthenticatedLogin(deps, { userId, ip });
}

export async function onUserPhoneLogin(deps: TagEvaluationDeps, payload: unknown) {
  const { userId, ip } = domainEventSchemas['identity.user.phone_login'].parse(payload);
  await onAuthenticatedLogin(deps, { userId, ip });
}

async function onAuthenticatedLogin(
  deps: TagEvaluationDeps,
  args: { userId: User['id']; ip?: string | null },
) {
  const { userId, ip } = args;
  await tryRemoveTag(deps, { userId, tagKey: 'inactive', reason: 'player logged in' });
  await tryRemoveTag(deps, { userId, tagKey: 'dormant_high_roller', reason: 'player logged in' });
  await evaluateSharedLoginIp(deps, userId, ip);
}

async function evaluateSharedLoginIp(
  deps: TagEvaluationDeps,
  userId: User['id'],
  ip?: string | null,
) {
  const normalizedIp = ip?.trim();
  if (!normalizedIp) {
    return;
  }

  const [multiAccountRule, bonusAbuserRule] = await Promise.all([
    getEnabledRule(deps, 'multi_account'),
    getEnabledRule(deps, 'bonus_abuser'),
  ]);
  if (!multiAccountRule && !bonusAbuserRule) {
    return;
  }

  const linkedUserIds = await deps.identityReader.getPlayerUserIdsSharingLoginIp(
    userId,
    normalizedIp,
  );
  if (linkedUserIds.length === 0) {
    return;
  }

  const userIds = [...new Set([userId, ...linkedUserIds])];
  await mapConcurrent(userIds, EVAL_CHUNK_SIZE, async (linkedUserId) => {
    if (multiAccountRule) {
      await tryAssignTag(deps, {
        userId: linkedUserId,
        tagKey: 'multi_account',
        reason: MULTI_ACCOUNT_REASON,
      });
    }
    if (bonusAbuserRule) {
      await tryAssignTag(deps, {
        userId: linkedUserId,
        tagKey: 'bonus_abuser',
        reason: BONUS_ABUSER_REASON,
      });
    }
  });
}
