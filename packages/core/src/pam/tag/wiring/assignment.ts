import {
  McpToolError,
  runActorAdminId,
  type ActionExecutionOutcome,
  type Player,
  type PlayerTags,
  type RunActor,
  type TagKey,
} from '@openora/core/contracts';
import type {
  CoreTokenCatalog,
  DrizzleTx,
  PluginContext,
  TypedContainer,
} from '@openora/core/server';
import { addTagAction, sendToManualReviewAction } from '../contract/agent-tools.js';
import {
  PlayerNotEligibleForTagError,
  PlayerNotFoundError,
} from '../service/assignment/assignment.errors.js';
import {
  assignPlayerTagForProposal,
  assignmentRefusal,
  type TagAssignmentRefusal,
} from '../service/assignment/assignment-refusal.js';
import { getActiveTagKeys } from '../service/assignment/list-player-tags.js';
import type { TagDeps } from '../service/shared/deps.js';
import { TagNotFoundError } from '../service/shared/shared.errors.js';

type ProposedAssignment = {
  playerId: Player['id'];
  tagKey: TagKey;
  reason: string;
  actor: RunActor;
};

function preconditionOutcome(refusal: string | null) {
  return refusal === null ? { ok: true as const } : { ok: false as const, code: refusal };
}

export function manualReviewRefusal(refusal: TagAssignmentRefusal | null) {
  return refusal === 'tag_already_active' ? 'already_in_manual_review' : refusal;
}

async function assignForProposal(
  tags: TagDeps,
  { playerId, tagKey, reason, actor }: ProposedAssignment,
): Promise<ActionExecutionOutcome> {
  try {
    const outcome = await assignPlayerTagForProposal(tags, {
      playerId,
      tagKey,
      assignReason: reason,
      assignActor: 'manual',
      assignActorUserId: runActorAdminId(actor),
    });
    return { outcome: outcome.status === 'created' ? 'applied' : 'already_applied' };
  } catch (err) {
    if (err instanceof PlayerNotFoundError) {
      throw new McpToolError('player_not_found');
    }
    if (err instanceof TagNotFoundError) {
      throw new McpToolError('tag_not_found');
    }
    if (err instanceof PlayerNotEligibleForTagError) {
      throw new McpToolError('player_not_eligible');
    }
    throw err;
  }
}

export function playerTagsPort(deps: TagDeps): PlayerTags {
  return {
    getActiveTagKeys: (userIds, tx) => getActiveTagKeys(deps, userIds, tx as DrizzleTx | undefined),
  };
}

export function registerTagActions(
  ctx: PluginContext<CoreTokenCatalog>,
  tagsOf: (c: TypedContainer<CoreTokenCatalog>) => TagDeps,
) {
  ctx.actions.register(addTagAction, (c) => {
    const tags = tagsOf(c);
    return {
      precondition: async ({ playerId, tagKey }) =>
        preconditionOutcome(await assignmentRefusal(tags, playerId, tagKey)),
      execute: ({ playerId, tagKey, reason }, _proposalId, actor) =>
        assignForProposal(tags, { playerId, tagKey, reason, actor }),
    };
  });

  ctx.actions.register(sendToManualReviewAction, (c) => {
    const tags = tagsOf(c);
    return {
      precondition: async ({ playerId }) =>
        preconditionOutcome(
          manualReviewRefusal(await assignmentRefusal(tags, playerId, 'withdrawal_review')),
        ),
      execute: ({ playerId, reason }, _proposalId, actor) =>
        assignForProposal(tags, { playerId, tagKey: 'withdrawal_review', reason, actor }),
    };
  });
}
