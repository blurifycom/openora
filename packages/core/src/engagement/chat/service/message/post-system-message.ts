import { sql, and, eq } from 'drizzle-orm';
import {
  type CommandMetadata,
  type ChatSystemMessage,
  CHAT_SYSTEM_AUTHOR_ID,
  CHAT_SYSTEM_AUTHOR_USERNAME,
  type CommandChatMessage,
  CHAT_SYSTEM_MESSAGE_VERSION,
} from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import type { DrizzleDb } from '@openora/core/server';
import type { ChatMessage, ChatRoom } from '../../contract/index.js';
import { chatMessage } from '../../schema/index.js';
import { isGlobalRoomId } from '../access/is-global-room.js';
import type { ChatDeps } from '../shared/deps.js';
import { publishChatEvent } from '../stream/publish-chat-event.js';
import { toMessage } from './message.mappers.js';

export function toWrittenSystemMessage(
  record: typeof chatMessage.$inferSelect,
  metadata: CommandMetadata,
): ChatSystemMessage {
  const message = toMessage(record);
  return { ...message, metadata, actorId: message.userId } as ChatSystemMessage;
}

export async function postSystemMessage(
  deps: ChatDeps,
  args: {
    messageId?: ChatMessage['id'];
    roomId: ChatRoom['id'] | null;
    actorId?: User['id'];
    username?: User['name'];
    metadata: CommandMetadata;
    tx?: unknown;
  },
): Promise<ChatSystemMessage> {
  const db = (args.tx as DrizzleDb | undefined) ?? deps.drizzle.db;
  const roomId = args.roomId && (await isGlobalRoomId(deps, args.roomId, db)) ? null : args.roomId;
  const [record] = await db
    .insert(chatMessage)
    .values({
      id: args.messageId,
      roomId,
      userId: args.actorId ?? CHAT_SYSTEM_AUTHOR_ID,
      username: args.username ?? CHAT_SYSTEM_AUTHOR_USERNAME,
      content: '',
      type: 'system',
      metadata: args.metadata,
    })
    .returning();
  const msg = toWrittenSystemMessage(record, args.metadata);
  if (!args.tx) {
    publishChatEvent(deps.transport, roomId, msg);
  }
  return msg;
}

export async function updateSystemMessage(
  deps: ChatDeps,
  args: {
    messageId: ChatMessage['id'];
    roomId: ChatRoom['id'] | null;
    actorId: User['id'];
    username?: User['name'];
    metadata: CommandMetadata;
    tx?: unknown;
  },
): Promise<CommandChatMessage> {
  const db = (args.tx as DrizzleDb | undefined) ?? deps.drizzle.db;
  const [record] = await db
    .update(chatMessage)
    .set({
      metadata: args.metadata,
      version: sql`greatest(${chatMessage.version}, ${CHAT_SYSTEM_MESSAGE_VERSION.updated})`,
    })
    .where(and(eq(chatMessage.id, args.messageId), eq(chatMessage.type, 'system')))
    .returning();
  if (!record) {
    throw new Error(`chat system card ${args.messageId} not found`);
  }
  const message = toWrittenSystemMessage(record, args.metadata);
  if (!args.tx) {
    publishChatEvent(deps.transport, message.roomId, message);
  }
  return message as CommandChatMessage;
}
