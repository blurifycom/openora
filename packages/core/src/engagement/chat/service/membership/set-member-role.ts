import { and, eq, isNull } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type { ChatRoomAssignableRole } from '../../contract/index.js';
import { chatRoom, chatRoomMember } from '../../schema/index.js';
import { findRoomMember } from '../moderation/assert-room-moderator.js';
import type { MembershipDeps } from '../shared/deps.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import {
  ChatRoomNotFoundError,
  ChatRoomNotMemberError,
  ChatRoomNotModeratorError,
  ChatRoomSelfModerationError,
} from '../shared/shared.errors.js';
import { expireInvitesSentBy, emitExpiredInvites } from './expire-pending-invites.js';
import { signalRoleChange } from './signal-member-joined.js';

export async function setMemberRole(
  deps: MembershipDeps,
  {
    actorId,
    roomId,
    userId,
    role,
    ip,
    userAgent,
  }: {
    actorId: Uuid;
    roomId: Uuid;
    userId: Uuid;
    role: ChatRoomAssignableRole;
  } & ClientMeta,
) {
  const { changed, expired } = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      const [room] = await t
        .select({ id: chatRoom.id })
        .from(chatRoom)
        .where(
          and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)),
        )
        .limit(1);
      if (!room) {
        throw new ChatRoomNotFoundError(roomId);
      }
      const actor = await findRoomMember(t, roomId, actorId);
      if (!actor) {
        throw new ChatRoomNotMemberError(roomId);
      }
      if (actor.role !== 'owner') {
        throw new ChatRoomNotModeratorError(roomId);
      }
      const target = await findRoomMember(t, roomId, userId);
      if (!target) {
        throw new ChatRoomNotMemberError(roomId);
      }
      if (actorId === userId) {
        throw new ChatRoomSelfModerationError();
      }
      if (target.role === 'owner') {
        throw new ChatRoomNotModeratorError(roomId);
      }
      if (target.role === role) {
        return { changed: null, expired: [] };
      }
      const updated = await t
        .update(chatRoomMember)
        .set({ role, roleAssignedAt: role === 'member' ? null : new Date() })
        .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
        .returning({ id: chatRoomMember.id });
      if (updated.length !== 1) {
        return { changed: null, expired: [] };
      }
      const expired = role === 'member' ? await expireInvitesSentBy(t, roomId, userId) : [];
      return { changed: target.role, expired };
    }),
  );
  const playerId = changed ? await deps.identityReader.getPlayerIdByUserIdSafe(actorId) : null;
  emitExpiredInvites(deps.events, expired, { actorId, actorPlayerId: playerId, ip, userAgent });
  if (changed) {
    deps.events.emit('chat.room.member.role-changed', {
      roomId,
      userId,
      changedBy: actorId,
      role,
      previousRole: changed,
      playerId,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
    await signalRoleChange(deps, roomId, userId, role);
  }
  return { success: true } as const;
}
