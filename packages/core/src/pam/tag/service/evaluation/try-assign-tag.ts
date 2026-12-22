import type { WalletReader, TagKey, TagRule, User, Player } from '@openora/core/contracts';
import { type PlayerTagAssignMetadata, SYSTEM_ACTOR_ID } from '@openora/core/pam/contracts/tag';
import { createLogger } from '@openora/core/server';
import { assignPlayerTag } from '../assignment/assign-player-tag.js';
import {
  TagAlreadyInUseError,
  TagAssignmentNotFoundError,
} from '../assignment/assignment.errors.js';
import { removePlayerTagIf } from '../assignment/remove-player-tag.js';
import { TagRuleNotFoundError } from '../rule/rule.errors.js';
import { getTagRule } from '../rule/upsert-tag-rule.js';
import { TagNotFoundError } from '../shared/shared.errors.js';
import type { TagEvaluationDeps } from './tag-evaluation-deps.js';

export const EVAL_CHUNK_SIZE = 100;

export const LAST_DEPOSIT_LOOKUP_CHUNK = 1000;

export const RECENT_DEPOSIT_REASON = 'completed a deposit';

export const tagEvaluationLogger = createLogger('pam-tag-evaluation');

export type LastDepositAts = NonNullable<WalletReader['getLastDepositAts']>;

export async function getEnabledRule(
  deps: TagEvaluationDeps,
  tagKey: TagKey,
): Promise<TagRule | null> {
  try {
    const rule = await getTagRule(deps.rule, tagKey);
    if (!rule.isEnabled) {
      return null;
    }
    return rule;
  } catch (e) {
    if (e instanceof TagRuleNotFoundError) {
      return null;
    }
    throw e;
  }
}

export async function tryAssignTag(
  deps: TagEvaluationDeps,
  args: {
    userId: User['id'];
    tagKey: TagKey;
    reason: string;
    assignMetadata?: PlayerTagAssignMetadata | null;
  },
) {
  const { userId, ...assignment } = args;
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    return;
  }
  await tryAssignPlayerTag(deps, { playerId, ...assignment });
}

export async function tryAssignPlayerTag(
  deps: TagEvaluationDeps,
  args: {
    playerId: Player['id'];
    tagKey: TagKey;
    reason: string;
    assignMetadata?: PlayerTagAssignMetadata | null;
  },
) {
  const { playerId, tagKey, reason, assignMetadata } = args;
  try {
    await assignPlayerTag(deps.tag, {
      playerId,
      tagKey,
      assignReason: reason,
      assignActor: 'scheduled',
      assignActorUserId: SYSTEM_ACTOR_ID,
      assignMetadata,
    });
  } catch (e) {
    if (e instanceof TagAlreadyInUseError) {
      return;
    }
    throw e;
  }
}

export async function tryRemoveTag(
  deps: TagEvaluationDeps,
  args: {
    userId: User['id'];
    tagKey: TagKey;
    reason: string;
    onlyIf?: (active: PlayerTagAssignMetadata | null) => boolean;
  },
) {
  const { userId, ...removal } = args;
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    return;
  }
  await tryRemovePlayerTag(deps, { playerId, ...removal });
}

export async function tryRemovePlayerTag(
  deps: TagEvaluationDeps,
  args: {
    playerId: Player['id'];
    tagKey: TagKey;
    reason: string;
    onlyIf?: (active: PlayerTagAssignMetadata | null) => boolean;
  },
) {
  const { playerId, tagKey, reason, onlyIf = () => true } = args;
  try {
    await removePlayerTagIf(
      deps.tag,
      {
        playerId,
        tagKey,
        removalReason: reason,
        removalActor: 'scheduled',
        removalActorUserId: SYSTEM_ACTOR_ID,
      },
      onlyIf,
    );
  } catch (e) {
    if (e instanceof TagAssignmentNotFoundError || e instanceof TagNotFoundError) {
      return;
    }
    throw e;
  }
}

export function findLastDepositAts(deps: TagEvaluationDeps): LastDepositAts | undefined {
  const read = deps.walletReader.getLastDepositAts?.bind(deps.walletReader);
  if (!read && !deps.warnedNoLastDepositAts) {
    deps.warnedNoLastDepositAts = true;
    tagEvaluationLogger.warn(
      'the bound WALLET_READER has no getLastDepositAts - recent_depositor is neither assigned nor swept',
    );
  }
  return read;
}
