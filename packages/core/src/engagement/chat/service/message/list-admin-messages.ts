import { and, eq, isNull, desc, count, ilike, asc } from 'drizzle-orm';
import { GLOBAL_CHAT_ROOM_ID, type Uuid } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { pageToOffset } from '@openora/core/server';
import type { ChatRoom, SortOrder } from '../../contract/index.js';
import { chatRoom, chatMessage } from '../../schema/index.js';
import { isGlobalRoom, isGlobalRoomId } from '../access/is-global-room.js';
import type { ChatDeps } from '../shared/deps.js';
import { ChatRoomNotFoundError } from '../shared/shared.errors.js';
import { toPublicMessage } from './to-public-message.js';

export async function listAdminRoomMessages(
  deps: ChatDeps,
  {
    roomId,
    page,
    limit,
    senderId,
    playerId,
    includeDeleted,
  }: {
    roomId: ChatRoom['id'] | typeof GLOBAL_CHAT_ROOM_ID;
    page: number;
    limit: number;
    senderId?: User['id'];
    playerId?: Uuid;
    includeDeleted: boolean;
  },
) {
  const roomWhere =
    roomId === GLOBAL_CHAT_ROOM_ID
      ? and(eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID), isNull(chatRoom.deletedAt))
      : and(eq(chatRoom.id, roomId), isNull(chatRoom.deletedAt));
  const [room] = await deps.drizzle.db
    .select({ id: chatRoom.id, slug: chatRoom.slug })
    .from(chatRoom)
    .where(roomWhere)
    .limit(1);
  if (!room) {
    throw new ChatRoomNotFoundError(roomId);
  }

  const playerSender = await playerSenderCondition(deps, playerId);
  if (playerSender === null) {
    return { items: [], total: 0, page, limit };
  }
  const where = and(
    isGlobalRoom(room) ? isNull(chatMessage.roomId) : eq(chatMessage.roomId, room.id),
    includeDeleted ? undefined : eq(chatMessage.isDeleted, false),
    senderId ? eq(chatMessage.userId, senderId) : undefined,
    playerSender,
  );
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(chatMessage)
      .where(where)
      .orderBy(desc(chatMessage.createdAt))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(chatMessage).where(where),
  ]);
  const accounts = await deps.accounts.getAccounts(rows.map((m) => m.userId));
  return {
    items: rows.flatMap((message) => {
      const account = accounts.get(message.userId);
      const mapped = toPublicMessage(message, account?.avatarUrl ?? null);
      return mapped ? [{ ...mapped, playerId: account?.player?.playerId ?? null }] : [];
    }),
    total: Number(n),
    page,
    limit,
  };
}

function toAdminMessageItem(
  row: Pick<
    typeof chatMessage.$inferSelect,
    'id' | 'createdAt' | 'roomId' | 'userId' | 'content' | 'attachment'
  > & { roomName: string | null },
  accounts: Awaited<ReturnType<ChatDeps['accounts']['getAccounts']>>,
) {
  const date = row.createdAt.toISOString();
  return {
    id: row.id,
    date,
    roomId: row.roomId ?? GLOBAL_CHAT_ROOM_ID,
    playerId: accounts.get(row.userId)?.player?.playerId ?? null,
    roomName: row.roomName ?? 'Global',
    content: row.content,
    attachment: row.attachment,
    time: date.slice(11, 19),
  };
}

export async function listAdminMessages(
  deps: ChatDeps,
  {
    page,
    limit,
    roomId,
    senderId,
    playerId,
    search,
    includeDeleted,
    sortOrder,
  }: {
    page: number;
    limit: number;
    roomId?: ChatRoom['id'] | typeof GLOBAL_CHAT_ROOM_ID;
    senderId?: User['id'];
    playerId?: Uuid;
    search?: string;
    includeDeleted: boolean;
    sortOrder: SortOrder;
  },
) {
  const roomCondition =
    roomId === GLOBAL_CHAT_ROOM_ID || (roomId && (await isGlobalRoomId(deps, roomId)))
      ? isNull(chatMessage.roomId)
      : roomId
        ? eq(chatMessage.roomId, roomId)
        : undefined;
  const playerSender = await playerSenderCondition(deps, playerId);
  if (playerSender === null) {
    return { items: [], total: 0, page, limit };
  }
  const where = and(
    eq(chatMessage.type, 'user'),
    roomCondition,
    senderId ? eq(chatMessage.userId, senderId) : undefined,
    playerSender,
    search ? ilike(chatMessage.content, `%${search}%`) : undefined,
    includeDeleted
      ? undefined
      : and(eq(chatMessage.isDeleted, false), isNull(chatMessage.deletedAt)),
  );
  const direction = sortOrder === 'asc' ? asc : desc;
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({
        id: chatMessage.id,
        createdAt: chatMessage.createdAt,
        roomId: chatMessage.roomId,
        userId: chatMessage.userId,
        roomName: chatRoom.name,
        content: chatMessage.content,
        attachment: chatMessage.attachment,
      })
      .from(chatMessage)
      .leftJoin(chatRoom, eq(chatRoom.id, chatMessage.roomId))
      .where(where)
      .orderBy(direction(chatMessage.createdAt))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db
      .select({ n: count() })
      .from(chatMessage)
      .leftJoin(chatRoom, eq(chatRoom.id, chatMessage.roomId))
      .where(where),
  ]);
  const accounts = await deps.accounts.getAccounts(rows.map((row) => row.userId));
  return {
    items: rows.map((row) => toAdminMessageItem(row, accounts)),
    total: Number(n),
    page,
    limit,
  };
}

async function playerSenderCondition(deps: ChatDeps, playerId: Uuid | undefined) {
  if (!playerId) {
    return undefined;
  }
  const userId = await deps.accounts.findUserIdByPlayerId(playerId);
  return userId ? eq(chatMessage.userId, userId) : null;
}
