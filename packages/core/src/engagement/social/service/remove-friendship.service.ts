import { and, isNull, isNotNull } from 'drizzle-orm';
import type { Uuid, FriendshipDissolvedPayload } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { friendship } from '../schema/index.js';
import { pairCondition, type SocialDeps } from './friendships.service.js';
import { FriendshipNotFoundError } from './social.errors.js';

async function dissolveFriendship(
  tx: DrizzleTx,
  userA: Uuid,
  userB: Uuid,
  actorId: Uuid,
  actorPlayerId: string | null,
  reason: 'removed_by_player' | 'blocked',
): Promise<FriendshipDissolvedPayload | undefined> {
  const rows = await tx
    .update(friendship)
    .set({ removedAt: new Date() })
    .where(
      and(
        pairCondition(userA, userB),
        isNull(friendship.removedAt),
        isNotNull(friendship.acceptedAt),
      ),
    )
    .returning();
  const removed = rows[0];
  if (!removed) {
    return undefined;
  }

  return {
    friendshipId: removed.id,
    actorId,
    actorPlayerId,
    otherUserId: removed.requesterId === actorId ? removed.addresseeId : removed.requesterId,
    reason,
  };
}

export async function removeFriend(
  deps: SocialDeps,
  callerId: Uuid,
  targetUserId: Uuid,
): Promise<void> {
  const callerPlayerId = await deps.identityReader.getPlayerIdByUserIdSafe(callerId);
  await deps.drizzle.db.transaction(async (tx) => {
    const dissolved = await dissolveFriendship(
      tx,
      callerId,
      targetUserId,
      callerId,
      callerPlayerId,
      'removed_by_player',
    );
    if (!dissolved) {
      throw new FriendshipNotFoundError(targetUserId);
    }
    await deps.events.emitInTransaction(tx, 'social.friendship.removed', dissolved);
  });
}

export async function dissolveFriendshipOnBlock(
  tx: unknown,
  blockerId: Uuid,
  blockedId: Uuid,
  blockerPlayerId: string | null,
): Promise<FriendshipDissolvedPayload | null> {
  const dissolved = await dissolveFriendship(
    tx as DrizzleTx,
    blockerId,
    blockedId,
    blockerId,
    blockerPlayerId,
    'blocked',
  );
  return dissolved ?? null;
}
