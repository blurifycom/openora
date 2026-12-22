import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  type ChatContextRooms,
  EnsureChatContextRoomInputSchema,
  ChatContextRefSchema,
  SystemEventMetadataSchema,
  type Uuid,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { CONTEXT_ROOM_SLUG_PREFIX, CHAT_ROOM_CLOSED_SIGNAL } from '../../contract/constants.js';
import type { ChatRoomClosedSignal } from '../../contract/index.js';
import { chatRoom, chatRoomConfiguration } from '../../schema/index.js';
import { addContextRoomMembers } from './add-context-room-member.js';
import {
  type ContextRoomDeps,
  writeContextRoom,
  withContextRoom,
  toContextRoom,
  signalContextRoom,
  publishContextRoomEffects,
} from './write-context-room.js';

export async function ensureContextRoom(
  deps: ContextRoomDeps,
  { tx, ...input }: Parameters<ChatContextRooms['ensureRoom']>[0],
) {
  const { ref, roomId, name, memberIds } = EnsureChatContextRoomInputSchema.parse(input);
  return writeContextRoom(deps, tx, async (t) => {
    const [inserted] = await t
      .insert(chatRoom)
      .values({
        id: roomId,
        name,
        slug: `${CONTEXT_ROOM_SLUG_PREFIX}${randomUUID()}`,
        kind: 'context',
        contextRef: ref,
        isPublic: false,
      })
      .onConflictDoNothing({ target: chatRoom.contextRef })
      .returning({ id: chatRoom.id });
    return withContextRoom(t, ref, async (room) => {
      if (inserted) {
        await t.insert(chatRoomConfiguration).values({ roomId: room.id });
        await deps.audit.recordInTransaction(t, {
          actorType: 'system',
          action: 'chat.context_room.created',
          resourceType: 'chat_room',
          resourceId: room.id,
          after: { ref, name },
        });
      }
      const closed = await isContextRoomClosed(t, room.id);
      const { addedUserIds, effects } = closed
        ? { addedUserIds: [], effects: [] }
        : await addContextRoomMembers(deps, t, { roomId: room.id, userIds: memberIds });
      return {
        result: {
          room: toContextRoom(room, ref, closed),
          created: inserted !== undefined,
          addedMemberIds: addedUserIds,
        },
        effects,
      };
    });
  });
}

export async function findContextRoom(deps: ContextRoomDeps, ref: string, tx?: unknown) {
  const [row] = await ((tx as DrizzleTx | undefined) ?? deps.drizzle.db)
    .select({ room: chatRoom, closed: chatRoomConfiguration.readOnlyMode })
    .from(chatRoom)
    .leftJoin(chatRoomConfiguration, eq(chatRoomConfiguration.roomId, chatRoom.id))
    .where(eq(chatRoom.contextRef, ChatContextRefSchema.parse(ref)))
    .limit(1);
  return row && !row.room.deletedAt ? toContextRoom(row.room, ref, row.closed === true) : null;
}

export function closeContextRoom(
  deps: ContextRoomDeps,
  { ref, tx }: Parameters<ChatContextRooms['close']>[0],
) {
  return writeContextRoom(deps, tx, (t) =>
    withContextRoom(t, ref, async (room) => {
      const [closed] = await t
        .insert(chatRoomConfiguration)
        .values({ roomId: room.id, readOnlyMode: true })
        .onConflictDoUpdate({
          target: chatRoomConfiguration.roomId,
          set: { readOnlyMode: true, updatedAt: new Date() },
          setWhere: eq(chatRoomConfiguration.readOnlyMode, false),
        })
        .returning({ id: chatRoomConfiguration.id });
      if (!closed) {
        return { result: { closed: false }, effects: [] };
      }
      await deps.audit.recordInTransaction(t, {
        actorType: 'system',
        action: 'chat.context_room.closed',
        resourceType: 'chat_room',
        resourceId: room.id,
        before: { readOnlyMode: false },
        after: { readOnlyMode: true },
      });
      const payload: ChatRoomClosedSignal = { roomId: room.id };
      return {
        result: { closed: true },
        effects: [() => signalContextRoom(deps, room.id, CHAT_ROOM_CLOSED_SIGNAL, payload)],
      };
    }),
  );
}

export async function postContextRoomEvent(
  deps: ContextRoomDeps,
  { ref, messageId, code, params = {}, tx }: Parameters<ChatContextRooms['postSystemEvent']>[0],
) {
  const metadata = SystemEventMetadataSchema.parse({ command: 'system_event', code, params });
  return writeContextRoom(deps, tx, (t) =>
    withContextRoom(t, ref, async (room) => {
      const message = await deps.systemWriter.postSystemMessage({
        messageId,
        roomId: room.id,
        metadata,
        tx: t,
      });
      return {
        result: { message },
        effects: [() => publishContextRoomEffects(deps, room.id, message)],
      };
    }),
  );
}

async function isContextRoomClosed(t: DrizzleTx, roomId: Uuid) {
  const [config] = await t
    .select({ readOnlyMode: chatRoomConfiguration.readOnlyMode })
    .from(chatRoomConfiguration)
    .where(eq(chatRoomConfiguration.roomId, roomId))
    .limit(1);
  return config?.readOnlyMode === true;
}
