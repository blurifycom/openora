import { isNull, eq, lt, and, desc, notInArray } from 'drizzle-orm';
import type { Account } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { DEFAULT_MESSAGE_LIMIT } from '../../contract/constants.js';
import type { ChatRoom } from '../../contract/index.js';
import { chatMessage } from '../../schema/index.js';
import { isGlobalRoom } from '../access/is-global-room.js';
import { verifyRoomAccess, verifyGlobalAccess } from '../access/verify-room-access.js';
import { excludedSenderIdsFor } from '../relation/excluded-sender-ids-for.js';
import { chatLogger } from '../shared/chat-logger.js';
import type { ChatDeps } from '../shared/deps.js';
import { toPublicMessages } from './to-public-message.js';

async function withAvatars<T extends { userId: string }>(deps: ChatDeps, messages: T[]) {
  const accounts = await deps.accounts
    .getAccounts(messages.map((m) => m.userId))
    .catch((err: unknown) => {
      chatLogger.warn({ err }, 'chat history avatars unavailable');
      return new Map<string, Account>();
    });
  return messages.map((message) => ({
    message,
    avatarUrl: accounts.get(message.userId)?.avatarUrl ?? null,
  }));
}

export async function getRoomMessages(
  deps: ChatDeps,
  {
    roomId,
    limit = DEFAULT_MESSAGE_LIMIT,
    before,
    viewerId,
  }: {
    roomId: ChatRoom['id'];
    limit?: number;
    before?: string;
    viewerId?: User['id'];
  },
) {
  const room = await verifyRoomAccess(deps, roomId, viewerId);

  const conditions = [
    isGlobalRoom(room) ? isNull(chatMessage.roomId) : eq(chatMessage.roomId, roomId),
    eq(chatMessage.isDeleted, false),
    isNull(chatMessage.deletedAt),
  ];
  if (before) {
    conditions.push(lt(chatMessage.createdAt, new Date(before)));
  }
  await appendExcludedSendersFilter(deps, conditions, viewerId);
  const messages = await deps.drizzle.db
    .select()
    .from(chatMessage)
    .where(and(...conditions))
    .orderBy(desc(chatMessage.createdAt))
    .limit(limit);
  return toPublicMessages(await withAvatars(deps, messages));
}

async function appendExcludedSendersFilter(
  deps: ChatDeps,
  conditions: ReturnType<typeof eq>[],
  viewerId?: User['id'],
) {
  if (!viewerId) {
    return;
  }
  const excluded = await excludedSenderIdsFor(deps, viewerId);
  if (excluded.size > 0) {
    conditions.push(notInArray(chatMessage.userId, [...excluded]));
  }
}

export async function getGlobalMessages(
  deps: ChatDeps,
  limit = DEFAULT_MESSAGE_LIMIT,
  viewerId?: User['id'],
) {
  await verifyGlobalAccess(deps, viewerId);
  const conditions = [
    isNull(chatMessage.roomId),
    eq(chatMessage.isDeleted, false),
    isNull(chatMessage.deletedAt),
  ];
  await appendExcludedSendersFilter(deps, conditions, viewerId);
  const messages = await deps.drizzle.db
    .select()
    .from(chatMessage)
    .where(and(...conditions))
    .orderBy(desc(chatMessage.createdAt))
    .limit(limit);
  return toPublicMessages(await withAvatars(deps, messages));
}
