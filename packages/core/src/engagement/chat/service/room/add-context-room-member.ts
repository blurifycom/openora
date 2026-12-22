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
  return writeContextRoom(deps, tx, (t, effects) =>
    withContextRoom(t, ref, async (room) => {
      const added = await addContextRoomMembers(deps, t, {
        roomId: room.id,
        userIds: [userId],
        effects,
      });
      return { added: added.length > 0 };
    }),
  );
}

export function removeContextRoomMember(
  deps: ContextRoomDeps,
  { ref, userId, tx }: Parameters<ChatContextRooms['removeMember']>[0],
) {
  return writeContextRoom(deps, tx, (t, effects) =>
    withContextRoom(t, ref, async (room) => {
      const [removed] = await t
        .delete(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, room.id), eq(chatRoomMember.userId, userId)))
        .returning({ id: chatRoomMember.id });
      if (!removed) {
        return { removed: false };
      }
      await deps.audit.recordInTransaction(t, {
        actorType: 'system',
        action: 'chat.context_room.member.removed',
        resourceType: 'chat_room_member',
        resourceId: removed.id,
        before: { roomId: room.id, userId },
      });
      effects.push(async () => {
        deps.events.emit('chat.room.member.removed', {
          roomId: room.id,
          userId,
          removedBy: CHAT_SYSTEM_AUTHOR_ID,
          ip: null,
          userAgent: null,
        });
        await revokeChannelBestEffort(deps.transport, userId, room.id);
      });
      return { removed: true };
    }),
  );
}

export async function addContextRoomMembers(
  deps: ContextRoomDeps,
  t: DrizzleTx,
  { roomId, userIds, effects }: { roomId: Uuid; userIds: readonly Uuid[]; effects: Effect[] },
) {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) {
    return [];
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
  if (addedUserIds.length > 0) {
    effects.push(() => announceContextRoomJoined(deps, roomId, addedUserIds));
  }
  return addedUserIds;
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
