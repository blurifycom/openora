import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { type Uuid, DAY_MS } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import { OWNERLESS_ROOM_RETENTION_DAYS } from '../../contract/constants.js';
import { chatRoomMember, chatRoom } from '../../schema/index.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';

export function reopenAccountInRoom(t: DrizzleTx, roomId: Uuid, userId: Uuid) {
  return withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
    const [member] = await t
      .select({ accountClosedAt: chatRoomMember.accountClosedAt })
      .from(chatRoomMember)
      .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
      .limit(1);
    const cleared = await t
      .update(chatRoomMember)
      .set({ accountClosedAt: null })
      .where(
        and(
          eq(chatRoomMember.roomId, roomId),
          eq(chatRoomMember.userId, userId),
          isNotNull(chatRoomMember.accountClosedAt),
        ),
      )
      .returning({ id: chatRoomMember.id });
    const closedAt = member?.accountClosedAt;
    if (cleared.length !== 1 || !closedAt) {
      return null;
    }
    const [room] = await t
      .select({
        name: chatRoom.name,
        creatorId: chatRoom.creatorId,
        scheduledDeletionAt: chatRoom.scheduledDeletionAt,
      })
      .from(chatRoom)
      .where(eq(chatRoom.id, roomId))
      .limit(1);
    if (!room || room.creatorId || !room.scheduledDeletionAt) {
      return null;
    }
    if (
      room.scheduledDeletionAt.getTime() !==
      closedAt.getTime() + OWNERLESS_ROOM_RETENTION_DAYS * DAY_MS
    ) {
      return null;
    }
    const [uncancelled] = await t
      .update(chatRoom)
      .set({ creatorId: userId, scheduledDeletionAt: null })
      .where(and(eq(chatRoom.id, roomId), isNotNull(chatRoom.scheduledDeletionAt)))
      .returning({ id: chatRoom.id });
    if (!uncancelled) {
      return null;
    }
    await t
      .update(chatRoomMember)
      .set({ role: 'owner', roleAssignedAt: new Date() })
      .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)));
    const recipients = await t
      .select({ userId: chatRoomMember.userId })
      .from(chatRoomMember)
      .where(and(eq(chatRoomMember.roomId, roomId), isNull(chatRoomMember.accountClosedAt)));
    return { roomName: room.name, memberIds: recipients.map((m) => m.userId) };
  });
}
