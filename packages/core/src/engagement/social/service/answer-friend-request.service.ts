import { and, eq, isNull, SQL } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { chatUserBlock } from '@openora/core/engagement/schema/chat';
import type { Friendship } from '../contract/index.js';
import { friendship } from '../schema/index.js';
import {
  type SocialDeps,
  playersWithUsername,
  acceptedPayload,
  toFriendshipDto,
} from './friendships.service.js';
import { pairBlockCondition } from './send-friend-request.service.js';
import { FriendRequestNotFoundError, FriendRequestUnavailableError } from './social.errors.js';

export async function acceptFriendRequest(
  deps: SocialDeps,
  callerId: Uuid,
  friendshipId: Uuid,
): Promise<Friendship> {
  const [pending] = await deps.drizzle.db
    .select({ requesterId: friendship.requesterId })
    .from(friendship)
    .where(
      and(
        eq(friendship.id, friendshipId),
        eq(friendship.addresseeId, callerId),
        isNull(friendship.acceptedAt),
        isNull(friendship.refusedAt),
        isNull(friendship.removedAt),
      ),
    );
  if (!pending) {
    throw new FriendRequestNotFoundError(friendshipId);
  }

  const blocks = await deps.drizzle.db
    .select({ blockerId: chatUserBlock.blockerId })
    .from(chatUserBlock)
    .where(and(isNull(chatUserBlock.removedAt), pairBlockCondition(callerId, pending.requesterId)));
  if (blocks.length > 0) {
    throw new FriendRequestUnavailableError();
  }

  const [callerPlayer] = await playersWithUsername(deps, [callerId]);
  if (!callerPlayer) {
    throw new Error(`Player profile missing for authenticated caller: ${callerId}`);
  }

  const updated = await deps.drizzle.db.transaction(async (tx) => {
    const [row] = await tx
      .update(friendship)
      .set({ acceptedAt: new Date() })
      .where(
        and(
          eq(friendship.id, friendshipId),
          eq(friendship.addresseeId, callerId),
          isNull(friendship.acceptedAt),
          isNull(friendship.refusedAt),
          isNull(friendship.removedAt),
        ),
      )
      .returning();
    if (!row) {
      throw new FriendRequestNotFoundError(friendshipId);
    }
    await deps.events.emitInTransaction(
      tx,
      'social.friend_request.accepted',
      acceptedPayload(row, callerId, callerPlayer.username),
    );
    return row;
  });
  return toFriendshipDto(updated);
}

export async function declineFriendRequest(
  deps: SocialDeps,
  callerId: Uuid,
  friendshipId: Uuid,
): Promise<void> {
  return withdrawFriendRequest(
    deps,
    friendshipId,
    eq(friendship.addresseeId, callerId),
    'social.friend_request.declined',
  );
}

export async function cancelFriendRequest(
  deps: SocialDeps,
  callerId: Uuid,
  friendshipId: Uuid,
): Promise<void> {
  return withdrawFriendRequest(
    deps,
    friendshipId,
    eq(friendship.requesterId, callerId),
    'social.friend_request.cancelled',
  );
}

async function withdrawFriendRequest(
  deps: SocialDeps,
  friendshipId: Uuid,
  party: SQL,
  event: 'social.friend_request.declined' | 'social.friend_request.cancelled',
): Promise<void> {
  await deps.drizzle.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(friendship)
      .set({ removedAt: new Date() })
      .where(
        and(
          eq(friendship.id, friendshipId),
          party,
          isNull(friendship.acceptedAt),
          isNull(friendship.refusedAt),
          isNull(friendship.removedAt),
        ),
      )
      .returning();
    if (!updated) {
      throw new FriendRequestNotFoundError(friendshipId);
    }
    await deps.events.emitInTransaction(tx, event, {
      friendshipId: updated.id,
      requesterId: updated.requesterId,
      addresseeId: updated.addresseeId,
    });
  });
}
