import { isNull, eq } from 'drizzle-orm';
import { mapDbError } from '@openora/core/common/errors';
import {
  AssignPlayerTagInput,
  type ClientMeta,
  type User,
  type Uuid,
} from '@openora/core/contracts';
import { DrizzleTx } from '@openora/core/server';
import { type PlayerTagWithTag, SYSTEM_ACTOR_ID } from '../../contract/index.js';
import type { PlayerTagAssignMetadata } from '../../contract/player-tag-assign-metadata.js';
import { playerTag } from '../../schema/index.js';
import type { TagDeps } from '../shared/deps.js';
import { findTagByKeyOrThrow, findActiveAssignment } from '../shared/find-active-assignment.js';
import { recordTagChange } from '../shared/record-tag-change.js';
import { toPlayerTagWithTag } from '../shared/shared.mappers.js';
import { TagAlreadyInUseError } from './assignment.errors.js';

export type AssignPlayerTagArgs = AssignPlayerTagInput & {
  assignMetadata?: PlayerTagAssignMetadata | null;
};

export function assignedByCountBreachOnly(metadata: PlayerTagAssignMetadata | null): boolean {
  return Boolean(metadata?.countBreach && !metadata.amountBreach && !metadata.amlScreening);
}

export function mergeAssignMetadata(
  existing: PlayerTagAssignMetadata | null,
  incoming: PlayerTagAssignMetadata | null | undefined,
): PlayerTagAssignMetadata | null {
  if (!incoming) {
    return existing;
  }
  if (!existing) {
    return assignedByCountBreachOnly(incoming) ? existing : incoming;
  }
  const amountBreach = existing.amountBreach ?? incoming.amountBreach;
  const countBreach = existing.countBreach ?? incoming.countBreach;
  const amlScreening = existing.amlScreening ?? incoming.amlScreening;
  if (
    amountBreach === existing.amountBreach &&
    countBreach === existing.countBreach &&
    amlScreening === existing.amlScreening
  ) {
    return existing;
  }
  return { amountBreach, countBreach, ...(amlScreening ? { amlScreening } : {}) };
}

export async function assignPlayerTagInTx(
  trx: DrizzleTx,
  args: AssignPlayerTagArgs,
): Promise<{ status: 'created'; row: PlayerTagWithTag } | { status: 'already_active' }> {
  const { tagKey, ...restArgs } = args;
  const foundTag = await findTagByKeyOrThrow(tagKey, trx);
  const [existing] = await findActiveAssignment(trx, foundTag.id, args.playerId);
  if (existing) {
    return mergeOntoActiveAssignment(trx, existing, args.assignMetadata);
  }
  const [created] = await trx
    .insert(playerTag)
    .values({ ...restArgs, tagId: foundTag.id })
    .onConflictDoNothing({
      target: [playerTag.tagId, playerTag.playerId],
      where: isNull(playerTag.removedAt),
    })
    .returning();
  if (!created) {
    const [winner] = await findActiveAssignment(trx, foundTag.id, args.playerId);
    return winner
      ? mergeOntoActiveAssignment(trx, winner, args.assignMetadata)
      : { status: 'already_active' };
  }
  return { status: 'created', row: toPlayerTagWithTag(created, foundTag.key) };
}

async function mergeOntoActiveAssignment(
  trx: DrizzleTx,
  active: typeof playerTag.$inferSelect,
  incoming: PlayerTagAssignMetadata | null | undefined,
): Promise<{ status: 'already_active' }> {
  const merged = mergeAssignMetadata(active.assignMetadata, incoming);
  if (merged !== active.assignMetadata) {
    await trx.update(playerTag).set({ assignMetadata: merged }).where(eq(playerTag.id, active.id));
  }
  return { status: 'already_active' };
}

export async function assignPlayerTag(deps: TagDeps, args: AssignPlayerTagArgs, meta?: ClientMeta) {
  try {
    const db = deps.drizzle.db;
    const outcome = await db.transaction(async (trx) => {
      const assigned = await assignPlayerTagInTx(trx, args);
      if (assigned.status === 'already_active') {
        return assigned;
      }
      const event = await recordTagChange(deps, trx, 'tag.player.assigned', {
        playerId: args.playerId,
        tagKey: args.tagKey,
        reason: args.assignReason,
        actorId: args.assignActorUserId ?? SYSTEM_ACTOR_ID,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      return { ...assigned, event };
    });
    if (outcome.status === 'already_active') {
      throw new TagAlreadyInUseError();
    }
    void deps.event.emit('tag.player.assigned', outcome.event);
    return outcome.row;
  } catch (e) {
    mapDbError(e);
  }
}

export async function assignWithdrawalReview(
  deps: TagDeps,
  review: AssignPlayerTagArgs,
): Promise<boolean> {
  return deps.drizzle.db.transaction(async (trx) => {
    const assigned = await assignPlayerTagInTx(trx, review);
    if (assigned.status !== 'created') {
      return false;
    }
    const event = await recordTagChange(deps, trx, 'tag.player.assigned', {
      playerId: review.playerId,
      tagKey: review.tagKey,
      reason: review.assignReason,
      actorId: review.assignActorUserId ?? SYSTEM_ACTOR_ID,
    });
    await deps.event.emitInTransaction(trx, 'tag.player.assigned', event);
    return true;
  });
}

export async function recordWithdrawalVerdict(
  deps: TagDeps,
  verdict: {
    userId: User['id'];
    transactionId: Uuid;
    reviewRequired: boolean;
    screenerReviewRequired: boolean;
  },
): Promise<void> {
  await deps.drizzle.db.transaction((trx) =>
    deps.event.emitInTransaction(trx, 'tag.withdrawal.screened', verdict),
  );
}
