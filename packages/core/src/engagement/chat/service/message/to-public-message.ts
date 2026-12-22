import { ChatAvatarUrlSchema, type ChatMessage } from '../../contract/index.js';
import { chatMessage } from '../../schema/index.js';
import { toSystemMessage, toMessage } from './message.mappers.js';

function toAvatarUrl(image: string | null): string | null {
  return ChatAvatarUrlSchema.safeParse(image).data ?? null;
}

export function toPublicMessage(
  record: typeof chatMessage.$inferSelect,
  avatarUrl: string | null,
): ChatMessage | null {
  if (record.type === 'system') {
    return toSystemMessage(record);
  }
  return { ...toMessage(record), avatarUrl: toAvatarUrl(avatarUrl) } as ChatMessage;
}

export function toPublicMessages(
  rows: { message: typeof chatMessage.$inferSelect; avatarUrl: string | null }[],
): ChatMessage[] {
  return rows
    .map(({ message, avatarUrl }) => toPublicMessage(message, avatarUrl))
    .filter((message) => message !== null);
}

export function toSentMessage(
  record: typeof chatMessage.$inferSelect,
  avatarUrl: string | null,
): ChatMessage {
  return { ...toMessage(record), avatarUrl: toAvatarUrl(avatarUrl) } as ChatMessage;
}
