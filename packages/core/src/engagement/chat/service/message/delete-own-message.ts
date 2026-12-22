import { eq, and, isNull } from 'drizzle-orm';
import {
  type RealtimeTransport,
  type AuditWritePort,
  type Uuid,
  type ClientMeta,
  chatChannel,
  GLOBAL_CHAT_ROOM_ID,
} from '@openora/core/contracts';
import { DrizzleService, findOneOrThrow } from '@openora/core/server';
import type { ChatMessage } from '../../contract/index.js';
import { chatMessage, chatRoom } from '../../schema/index.js';
import { chatLogger } from '../shared/chat-logger.js';
import {
  ChatMessageNotFoundError,
  ChatRoomNotFoundError,
  ChatSystemMessageProtectedError,
} from '../shared/shared.errors.js';
import { toSystemMessage, toMessage } from './message.mappers.js';
import type { User } from '@openora/core/pam/schema/identity';
import { emitAccessRefused } from '../access/emit-access-refused.js';
import { assertRoomModerator } from '../moderation/assert-room-moderator.js';
import type { ChatDeps } from '../shared/deps.js';

async function globalRoomId(deps: ChatDeps) {
  const [globalRoom] = await deps.drizzle.db
    .select({ id: chatRoom.id })
    .from(chatRoom)
    .where(and(eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID), isNull(chatRoom.deletedAt)))
    .limit(1);
  if (!globalRoom) {
    throw new ChatRoomNotFoundError(GLOBAL_CHAT_ROOM_ID);
  }
  return globalRoom.id;
}

export async function deleteOwnMessage(
  deps: ChatDeps,
  id: ChatMessage['id'],
  userId: User['id'],
  meta?: ClientMeta,
) {
  const message = findOneOrThrow(
    await deps.drizzle.db.select().from(chatMessage).where(eq(chatMessage.id, id)),
    new ChatMessageNotFoundError(id),
  );
  const roomId = message.roomId ?? (await globalRoomId(deps));
  await assertRoomModerator(deps.drizzle.db, roomId, userId);
  if (message.type === 'system') {
    await emitAccessRefused(deps.accounts, deps.events, {
      actorId: userId,
      resource: 'chat.message',
      action: 'delete',
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    throw new ChatSystemMessageProtectedError();
  }
  return deps.moderation.deleteMessage(id, userId, meta, 'player');
}

function toTombstone(record: typeof chatMessage.$inferSelect): ChatMessage | null {
  if (record.type === 'system') {
    const message = toSystemMessage(record);
    return message && { ...message, content: '', isDeleted: true };
  }
  return {
    ...toMessage(record),
    content: '',
    attachment: null,
    avatarUrl: null,
    isDeleted: true,
  } as ChatMessage;
}

export type MessageModerationDeps = {
  drizzle: DrizzleService;
  transport: RealtimeTransport;
  audit: AuditWritePort;
};

export async function deleteMessageAsModerator(
  deps: MessageModerationDeps,
  {
    id,
    actorId,
    meta,
    actorType = 'admin',
  }: {
    id: ChatMessage['id'];
    actorId: Uuid;
    meta?: ClientMeta;
    actorType?: 'admin' | 'player';
  },
) {
  const deleted = await deps.drizzle.db.transaction(async (tx) => {
    const message = findOneOrThrow(
      await tx.select().from(chatMessage).where(eq(chatMessage.id, id)),
      new ChatMessageNotFoundError(id),
    );
    const [updated] = await tx
      .update(chatMessage)
      .set({ isDeleted: true, deletedAt: new Date() })
      .where(
        and(
          eq(chatMessage.id, id),
          eq(chatMessage.isDeleted, false),
          isNull(chatMessage.deletedAt),
        ),
      )
      .returning();
    if (!updated) {
      return null;
    }
    await deps.audit.recordInTransaction(tx, {
      actorId,
      actorType,
      action: 'chat.message.deleted',
      resourceType: 'chat_message',
      resourceId: id,
      before: { isDeleted: false, roomId: message.roomId, userId: message.userId },
      after: { isDeleted: true },
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return updated;
  });
  const tombstone = deleted && toTombstone(deleted);
  if (deleted && tombstone) {
    void Promise.resolve()
      .then(() => deps.transport.remove(chatChannel(deleted.roomId), tombstone))
      .catch((err: unknown) => {
        chatLogger.error({ err, messageId: id }, 'chat realtime removal failed');
      });
  }
  return { success: true } as const;
}
