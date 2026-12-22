import { and, eq, isNull, count, inArray } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import { chatRoom, chatRoomMember, chatRoomRemove } from '../../schema/index.js';
import { findRoomMember } from '../moderation/assert-room-moderator.js';
import type { MembershipDeps } from '../shared/deps.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import {
  ChatRoomNotFoundError,
  ChatRoomNotMemberError,
  ChatRoomOwnerCannotLeaveError,
  ChatRoomLastModeratorError,
  ChatRoomSelfModerationError,
  ChatRoomNotModeratorError,
} from '../shared/shared.errors.js';
import {
  revokeChannelBestEffort,
  revokeRoomChannelBestEffort,
} from '../stream/revoke-channel-best-effort.js';
import { MODERATOR_ROLES } from './close-account-in-room.js';
import { expireInvitesSentBy, emitExpiredInvites } from './expire-pending-invites.js';

export async function leaveRoom(
  deps: MembershipDeps,
  { userId, roomId, ip, userAgent }: { userId: Uuid; roomId: Uuid } & ClientMeta,
) {
  const { removed, isPublic, expired } = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      const [room] = await t
        .select({ id: chatRoom.id, isPublic: chatRoom.isPublic })
        .from(chatRoom)
        .where(
          and(eq(chatRoom.id, roomId), eq(chatRoom.kind, 'standard'), isNull(chatRoom.deletedAt)),
        )
        .limit(1);
      if (!room) {
        throw new ChatRoomNotFoundError(roomId);
      }
      const member = await findRoomMember(t, roomId, userId);
      if (!room.isPublic && !member) {
        throw new ChatRoomNotMemberError(roomId);
      }
      if (member?.role === 'owner') {
        throw new ChatRoomOwnerCannotLeaveError();
      }
      if (member?.role === 'moderator') {
        const [{ modCount }] = await t
          .select({ modCount: count() })
          .from(chatRoomMember)
          .where(
            and(eq(chatRoomMember.roomId, roomId), inArray(chatRoomMember.role, MODERATOR_ROLES)),
          );
        if (Number(modCount) <= 1) {
          throw new ChatRoomLastModeratorError();
        }
      }
      const deleted = await t
        .delete(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
        .returning();
      const expired = await expireInvitesSentBy(t, roomId, userId);
      return { removed: deleted, isPublic: room.isPublic, expired };
    }),
  );
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  emitExpiredInvites(deps.events, expired, {
    actorId: userId,
    actorPlayerId: playerId,
    ip,
    userAgent,
  });
  if (removed.length > 0) {
    deps.events.emit('chat.room.member.left', {
      roomId,
      userId,
      playerId,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
    if (!isPublic) {
      await revokeChannelBestEffort(deps.transport, userId, roomId);
    }
  }
  return { success: true } as const;
}

export async function removeRoomMember(
  deps: MembershipDeps,
  {
    moderatorId,
    roomId,
    userId,
    reason = '',
    ip,
    userAgent,
  }: { moderatorId: Uuid; roomId: Uuid; userId: Uuid; reason?: string } & ClientMeta,
) {
  if (moderatorId === userId) {
    throw new ChatRoomSelfModerationError();
  }
  const { removed, expired } = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      const moderator = await findRoomMember(t, roomId, moderatorId);
      if (!moderator) {
        throw new ChatRoomNotMemberError(roomId);
      }
      if (moderator.role !== 'moderator' && moderator.role !== 'owner') {
        throw new ChatRoomNotModeratorError(roomId);
      }
      const target = await findRoomMember(t, roomId, userId);
      if (moderator.role !== 'owner' && target && target.role !== 'member') {
        throw new ChatRoomNotModeratorError(roomId);
      }
      const removed = await t
        .delete(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
        .returning({ id: chatRoomMember.id });
      if (removed.length === 0) {
        return { removed: false, expired: [] };
      }
      const expired = await expireInvitesSentBy(t, roomId, userId);
      const [removal] = await t
        .insert(chatRoomRemove)
        .values({ roomId, userId, removedBy: moderatorId, reason })
        .returning({ id: chatRoomRemove.id });
      await deps.audit.recordInTransaction(t, {
        actorId: moderatorId,
        actorType: 'player',
        action: 'chat.room.member.removed',
        resourceType: 'chat_room_remove',
        resourceId: removal.id,
        after: { roomId, userId, reason },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      return { removed: true, expired };
    }),
  );
  emitExpiredInvites(deps.events, expired, {
    actorId: moderatorId,
    actorPlayerId:
      expired.length > 0 ? await deps.identityReader.getPlayerIdByUserIdSafe(moderatorId) : null,
    ip,
    userAgent,
  });
  if (removed) {
    deps.events.emit('chat.room.member.removed', {
      roomId,
      userId,
      removedBy: moderatorId,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
    await revokeRoomChannelBestEffort(deps.drizzle.db, deps.transport, userId, roomId);
  }
  return { success: true } as const;
}
