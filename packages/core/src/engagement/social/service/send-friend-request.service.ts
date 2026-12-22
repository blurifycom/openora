import { and, isNull, eq, or } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { chatUserBlock } from '@openora/core/engagement/schema/chat';
import { isUniqueConstraintViolation } from '@openora/core/server';
import type { Friendship } from '../contract/index.js';
import { friendship } from '../schema/index.js';
import {
  type SocialDeps,
  playersWithUsername,
  pairCondition,
  toFriendshipDto,
  type FriendshipRow,
  acceptedPayload,
} from './friendships.service.js';
import {
  SelfFriendRequestError,
  FriendRequestTargetNotFoundError,
  FriendRequestUnavailableError,
  BlockedBySelfError,
  FriendRequestsDisabledError,
  RequestAlreadyPendingError,
  FriendRequestRefusedError,
  AlreadyFriendsError,
} from './social.errors.js';

export async function sendFriendRequest(
  deps: SocialDeps,
  callerId: Uuid,
  targetUserId: Uuid,
): Promise<Friendship> {
  if (targetUserId === callerId) {
    throw new SelfFriendRequestError();
  }

  const players = await playersWithUsername(deps, [callerId, targetUserId]);
  const targetPlayer = players.find((p) => p.userId === targetUserId);
  const callerPlayer = players.find((p) => p.userId === callerId);

  if (!targetPlayer) {
    throw new FriendRequestTargetNotFoundError(targetUserId);
  }
  if (targetPlayer.closed) {
    throw new FriendRequestUnavailableError();
  }
  if (!callerPlayer) {
    throw new Error(`Player profile missing for authenticated caller: ${callerId}`);
  }

  const blocks = await deps.drizzle.db
    .select({ blockerId: chatUserBlock.blockerId, blockedId: chatUserBlock.blockedId })
    .from(chatUserBlock)
    .where(and(isNull(chatUserBlock.removedAt), pairBlockCondition(callerId, targetUserId)));
  if (blocks.some((b) => b.blockerId === targetUserId && b.blockedId === callerId)) {
    throw new FriendRequestUnavailableError();
  }
  if (blocks.some((b) => b.blockerId === callerId && b.blockedId === targetUserId)) {
    throw new BlockedBySelfError();
  }
  if (!targetPlayer.allowFriendRequests) {
    const [existing] = await deps.drizzle.db
      .select({ id: friendship.id })
      .from(friendship)
      .where(and(pairCondition(callerId, targetUserId), isNull(friendship.removedAt)))
      .limit(1);
    if (!existing) {
      throw new FriendRequestsDisabledError();
    }
  }

  try {
    const inserted = await deps.drizzle.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(friendship)
        .values({ requesterId: callerId, addresseeId: targetUserId })
        .returning();
      if (!row) {
        throw new Error('Friend request insert returned no row');
      }
      await deps.events.emitInTransaction(tx, 'social.friend_request.sent', {
        friendshipId: row.id,
        requesterId: row.requesterId,
        addresseeId: row.addresseeId,
        requesterUsername: callerPlayer.username,
      });
      return row;
    });
    return toFriendshipDto(inserted);
  } catch (error) {
    if (!isUniqueConstraintViolation(error)) {
      throw error;
    }
  }

  return toFriendshipDto(
    await resolveExistingPair(deps, callerId, targetUserId, callerPlayer.username),
  );
}

async function resolveExistingPair(
  deps: SocialDeps,
  callerId: Uuid,
  targetUserId: Uuid,
  callerUsername: string,
): Promise<FriendshipRow> {
  return deps.drizzle.db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(friendship)
      .where(and(pairCondition(callerId, targetUserId), isNull(friendship.removedAt)))
      .for('update')
      .limit(1);
    const existing = rows[0];
    if (!existing) {
      throw new RequestAlreadyPendingError();
    }
    if (existing.refusedAt !== null) {
      throw new FriendRequestRefusedError();
    }
    if (existing.acceptedAt !== null) {
      throw new AlreadyFriendsError();
    }
    if (existing.requesterId === callerId) {
      throw new RequestAlreadyPendingError();
    }

    const updatedRows = await tx
      .update(friendship)
      .set({ acceptedAt: new Date(), refusedAt: null })
      .where(eq(friendship.id, existing.id))
      .returning();
    const updated = updatedRows[0];
    if (!updated) {
      throw new RequestAlreadyPendingError();
    }
    await deps.events.emitInTransaction(
      tx,
      'social.friend_request.accepted',
      acceptedPayload(updated, callerId, callerUsername),
    );
    return updated;
  });
}

export function pairBlockCondition(callerId: Uuid, targetUserId: Uuid) {
  return or(
    and(eq(chatUserBlock.blockerId, targetUserId), eq(chatUserBlock.blockedId, callerId)),
    and(eq(chatUserBlock.blockerId, callerId), eq(chatUserBlock.blockedId, targetUserId)),
  );
}
