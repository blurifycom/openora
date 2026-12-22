import { and, eq, isNull, isNotNull, lte, count } from 'drizzle-orm';
import type { RealtimeTransport, AuditWritePort, Uuid } from '@openora/core/contracts';
import {
  DrizzleService,
  type EventBus,
  withAdvisoryXactLock,
  mapConcurrent,
} from '@openora/core/server';
import { chatRoom, chatRoomMember, chatMessage, chatMute } from '../../schema/index.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import {
  ROOM_REVOKE_CONCURRENCY,
  revokeChannelBestEffort,
} from '../stream/revoke-channel-best-effort.js';

export type RoomPurgeDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  transport: RealtimeTransport;
  audit: AuditWritePort;
};

export async function listDueRooms(deps: RoomPurgeDeps, limit: number): Promise<Uuid[]> {
  const due = await deps.drizzle.db
    .select({ id: chatRoom.id })
    .from(chatRoom)
    .where(
      and(
        eq(chatRoom.isPublic, false),
        isNull(chatRoom.deletedAt),
        isNotNull(chatRoom.scheduledDeletionAt),
        lte(chatRoom.scheduledDeletionAt, new Date()),
      ),
    )
    .orderBy(chatRoom.scheduledDeletionAt)
    .limit(limit);
  return due.map((room) => room.id);
}

export async function purgeRoom(deps: RoomPurgeDeps, roomId: Uuid) {
  const result = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      const [room] = await t
        .select({ id: chatRoom.id })
        .from(chatRoom)
        .where(
          and(
            eq(chatRoom.id, roomId),
            eq(chatRoom.isPublic, false),
            isNull(chatRoom.deletedAt),
            isNotNull(chatRoom.scheduledDeletionAt),
            lte(chatRoom.scheduledDeletionAt, new Date()),
          ),
        )
        .limit(1);
      if (!room) {
        return null;
      }
      const members = await t
        .select({ userId: chatRoomMember.userId })
        .from(chatRoomMember)
        .where(eq(chatRoomMember.roomId, roomId));
      const [messages] = await t
        .select({ value: count() })
        .from(chatMessage)
        .where(eq(chatMessage.roomId, roomId));
      const messageCount = messages?.value ?? 0;
      await t.delete(chatMute).where(eq(chatMute.roomId, roomId));
      await deps.audit.recordInTransaction(t, {
        actorType: 'system',
        action: 'chat.private_room.purged',
        resourceType: 'chat_room',
        resourceId: roomId,
        after: { messageCount },
      });
      await t.delete(chatRoom).where(eq(chatRoom.id, roomId));
      return { memberIds: members.map((m) => m.userId), messageCount };
    }),
  );
  if (!result) {
    return false;
  }
  deps.events.emit('chat.private_room.purged', {
    roomId,
    messageCount: result.messageCount,
  });
  await mapConcurrent(result.memberIds, ROOM_REVOKE_CONCURRENCY, (memberId) =>
    revokeChannelBestEffort(deps.transport, memberId, roomId),
  );
  return true;
}
