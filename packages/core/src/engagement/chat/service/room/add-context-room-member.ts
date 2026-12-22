import { and, eq } from 'drizzle-orm';
import {
  type ChatContextRooms,
  CHAT_SYSTEM_AUTHOR_ID,
  type Uuid,
  type Account,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { isChatStaffRole, CHAT_MEMBER_JOINED_SIGNAL } from '../../contract/constants.js';
import type { ChatMemberJoinedSignal } from '../../contract/index.js';
import { chatRoomMember } from '../../schema/index.js';
import { chatLogger } from '../shared/chat-logger.js';
import { revokeChannelBestEffort } from '../stream/revoke-channel-best-effort.js';
import {
  type ContextRoomDeps,
  writeContextRoom,
  withContextRoom,
  type Effect,
  signalContextRoom,
} from './write-context-room.js';

export function addContextRoomMember(
  deps: ContextRoomDeps,
  { ref, userId, tx }: Parameters<ChatContextRooms['addMember']>[0],
) {
  return writeContextRoom(deps, tx, (t) =>
    withContextRoom(t, ref, async (room) => {
      const { addedUserIds, effects } = await addContextRoomMembers(deps, t, {
        roomId: room.id,
        userIds: [userId],
      });
      return { result: { added: addedUserIds.length > 0 }, effects };
    }),
  );
}

export function removeContextRoomMember(
  deps: ContextRoomDeps,
  { ref, userId, tx }: Parameters<ChatContextRooms['removeMember']>[0],
) {
  return writeContextRoom(deps, tx, (t) =>
    withContextRoom(t, ref, async (room) => {
      const [removed] = await t
        .delete(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, room.id), eq(chatRoomMember.userId, userId)))
        .returning({ id: chatRoomMember.id });
      if (!removed) {
        return { result: { removed: false }, effects: [] };
      }
      await deps.audit.recordInTransaction(t, {
        actorType: 'system',
        action: 'chat.context_room.member.removed',
        resourceType: 'chat_room_member',
        resourceId: removed.id,
        before: { roomId: room.id, userId },
      });
      const announceRemoval = async () => {
        deps.events.emit('chat.room.member.removed', {
          roomId: room.id,
          userId,
          removedBy: CHAT_SYSTEM_AUTHOR_ID,
          ip: null,
          userAgent: null,
        });
        await revokeChannelBestEffort(deps.transport, userId, room.id);
      };
      return { result: { removed: true }, effects: [announceRemoval] };
    }),
  );
}

export async function addContextRoomMembers(
  deps: ContextRoomDeps,
  t: DrizzleTx,
  { roomId, userIds }: { roomId: Uuid; userIds: readonly Uuid[] },
): Promise<{ addedUserIds: Uuid[]; effects: Effect[] }> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) {
    return { addedUserIds: [], effects: [] };
  }
  const added = await t
    .insert(chatRoomMember)
    .values(unique.map((userId) => ({ roomId, userId })))
    .onConflictDoNothing()
    .returning({ id: chatRoomMember.id, userId: chatRoomMember.userId });
  await deps.audit.recordManyInTransaction(
    t,
    added.map((member) => ({
      actorType: 'system',
      action: 'chat.context_room.member.added',
      resourceType: 'chat_room_member',
      resourceId: member.id,
      after: { roomId, userId: member.userId },
    })),
  );
  const addedUserIds = added.map((member) => member.userId);
  const effects =
    addedUserIds.length > 0 ? [() => announceContextRoomJoined(deps, roomId, addedUserIds)] : [];
  return { addedUserIds, effects };
}

async function announceContextRoomJoined(deps: ContextRoomDeps, roomId: Uuid, userIds: Uuid[]) {
  const accounts = await deps.accounts
    .getAccounts(userIds)
    .catch((err: unknown): Map<string, Account> | null => {
      chatLogger.warn({ err, roomId }, 'chat context room joiner accounts read failed');
      return null;
    });
  for (const userId of userIds) {
    const account = accounts?.get(userId);
    deps.events.emit('chat.room.member.joined', {
      roomId,
      userId,
      playerId: account?.player?.playerId ?? null,
      auditRecorded: true,
      ip: null,
      userAgent: null,
    });
    if (accounts && !isChatStaffRole(account?.role)) {
      const payload: ChatMemberJoinedSignal = { roomId, userId };
      await signalContextRoom(deps, roomId, CHAT_MEMBER_JOINED_SIGNAL, payload);
    }
  }
}
