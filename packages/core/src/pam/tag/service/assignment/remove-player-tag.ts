import { eq } from 'drizzle-orm';
import { mapDbError } from '@openora/core/common/errors';
import {
  RemovePlayerTagInput,
  type ClientMeta,
  ReplacePlayerTagInput,
} from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { SYSTEM_ACTOR_ID } from '../../contract/index.js';
import type { PlayerTagAssignMetadata } from '../../contract/assignment.js';
import { playerTag } from '../../schema/index.js';
import type { TagDeps } from '../shared/deps.js';
import {
  findTagByKeyOrThrow,
  findActiveAssignment,
  findActiveAssignmentByKey,
} from '../shared/find-active-assignment.js';
import { recordTagChange } from '../shared/record-tag-change.js';
import { toPlayerTagWithTag } from '../shared/shared.mappers.js';
import { assignPlayerTagInTx } from './assign-player-tag.js';
import {
  TagRemovalReasonRequiredError,
  TagAssignmentNotFoundError,
  TagAlreadyInUseError,
} from './assignment.errors.js';

const DEFAULT_MANUAL_REMOVAL_REASON = 'manual tag removal';

export function resolveRemovalReason(reason: string | undefined, isSticky: boolean) {
  const normalized = reason?.trim();
  if (isSticky && !normalized) {
    throw new TagRemovalReasonRequiredError();
  }
  return normalized || DEFAULT_MANUAL_REMOVAL_REASON;
}

async function removePlayerTagInTx(
  trx: DrizzleTx,
  args: RemovePlayerTagInput,
  onlyIf: (active: PlayerTagAssignMetadata | null) => boolean = () => true,
) {
  const foundTag = await findTagByKeyOrThrow(args.tagKey, trx);
  const removalReason = resolveRemovalReason(args.removalReason, foundTag.isSticky);
  const active = findOneOrThrow(
    await findActiveAssignment(trx, foundTag.id, args.playerId),
    new TagAssignmentNotFoundError(args.playerId),
  );
  if (!onlyIf(active.assignMetadata)) {
    return null;
  }
  const [updated] = await trx
    .update(playerTag)
    .set({
      removedAt: new Date(),
      removalReason,
      removalActor: args.removalActor,
      removalActorUserId: args.removalActorUserId,
    })
    .where(eq(playerTag.id, active.id))
    .returning();
  return toPlayerTagWithTag(updated, foundTag.key);
}

export async function removePlayerTag(
  deps: TagDeps,
  args: RemovePlayerTagInput,
  meta?: ClientMeta,
) {
  const removed = await removePlayerTagIf(deps, args, () => true, meta);
  if (!removed) {
    throw new TagAssignmentNotFoundError(args.playerId);
  }
  return removed;
}

export async function removePlayerTagIf(
  deps: TagDeps,
  args: RemovePlayerTagInput,
  onlyIf: (active: PlayerTagAssignMetadata | null) => boolean,
  meta?: ClientMeta,
) {
  try {
    const db = deps.drizzle.db;
    const result = await db.transaction(async (trx) => {
      const removed = await removePlayerTagInTx(trx, args, onlyIf);
      if (!removed) {
        return null;
      }
      const recorded = await recordTagChange(deps, trx, 'tag.player.removed', {
        playerId: args.playerId,
        tagKey: args.tagKey,
        reason: removed.removalReason ?? DEFAULT_MANUAL_REMOVAL_REASON,
        actorId: args.removalActorUserId ?? SYSTEM_ACTOR_ID,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      return { row: removed, event: recorded };
    });
    if (!result) {
      return null;
    }
    void deps.event.emit('tag.player.removed', result.event);
    return result.row;
  } catch (e) {
    mapDbError(e);
  }
}

async function removeIfHeld(trx: DrizzleTx, args: RemovePlayerTagInput): Promise<boolean> {
  try {
    await removePlayerTagInTx(trx, args);
    return true;
  } catch (e) {
    if (e instanceof TagAssignmentNotFoundError) {
      return false;
    }
    throw e;
  }
}

export async function replacePlayerTag(deps: TagDeps, args: ReplacePlayerTagInput) {
  try {
    const db = deps.drizzle.db;
    const { removalReason, ...assignArgs } = args;
    const [activeAtStart] = await findActiveAssignmentByKey(db, args.playerId, args.tagKey);
    const result = await db.transaction(async (trx) => {
      await trx
        .select({ id: player.id })
        .from(player)
        .where(eq(player.id, args.playerId))
        .for('update');

      const [activeAfterWait] = await findActiveAssignmentByKey(trx, args.playerId, args.tagKey);
      if (
        activeAfterWait &&
        (activeAtStart === undefined || activeAfterWait.id !== activeAtStart.id)
      ) {
        throw new TagAlreadyInUseError();
      }

      const removed = await removeIfHeld(trx, {
        playerId: args.playerId,
        tagKey: args.tagKey,
        removalReason,
        removalActor: args.assignActor,
        removalActorUserId: args.assignActorUserId,
      });
      const assigned = await assignPlayerTagInTx(trx, assignArgs);
      if (assigned.status === 'already_active') {
        throw new TagAlreadyInUseError();
      }
      const actorId = args.assignActorUserId ?? SYSTEM_ACTOR_ID;
      const removedEvent = removed
        ? await recordTagChange(deps, trx, 'tag.player.removed', {
            playerId: args.playerId,
            tagKey: args.tagKey,
            reason: removalReason,
            actorId,
          })
        : null;
      const assignedEvent = await recordTagChange(deps, trx, 'tag.player.assigned', {
        playerId: args.playerId,
        tagKey: args.tagKey,
        reason: args.assignReason,
        actorId,
      });
      return { row: assigned.row, removedEvent, assignedEvent };
    });
    if (result.removedEvent) {
      void deps.event.emit('tag.player.removed', result.removedEvent);
    }
    void deps.event.emit('tag.player.assigned', result.assignedEvent);
    return result.row;
  } catch (e) {
    mapDbError(e);
  }
}
