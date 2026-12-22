import {
  type SQL,
  and,
  eq,
  sql,
  isNull,
  asc,
  desc,
  ilike,
  getTableColumns,
  gte,
  count,
} from 'drizzle-orm';
import { GLOBAL_CHAT_ROOM_ID, HOUR_MS } from '@openora/core/contracts';
import { pageToOffset } from '@openora/core/server';
import type { ChatRoomCategory, AdminRoomSortBy, SortOrder } from '../../contract/index.js';
import { chatMessage, chatRoom, chatRoomMember } from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';
import { toRoom } from './room.mappers.js';

function perRoomMessages(query: (roomMessages: SQL | undefined) => SQL) {
  const visible = (room: SQL) =>
    and(room, eq(chatMessage.type, 'user'), eq(chatMessage.isDeleted, false));
  return sql`CASE WHEN ${eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID)} THEN ${query(visible(isNull(chatMessage.roomId)))} ELSE ${query(visible(eq(chatMessage.roomId, chatRoom.id)))} END`;
}

export async function listAdminRooms(
  deps: ChatDeps,
  {
    page,
    limit,
    name,
    category,
    sortBy,
    sortOrder,
    activityWindowHours,
  }: {
    page: number;
    limit: number;
    name?: string;
    category?: ChatRoomCategory;
    sortBy: AdminRoomSortBy;
    sortOrder: SortOrder;
    activityWindowHours: number;
  },
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const col = sortBy === 'name' ? chatRoom.name : chatRoom.createdAt;
  const where = and(
    eq(chatRoom.isPublic, true),
    isNull(chatRoom.deletedAt),
    name ? ilike(chatRoom.name, `%${name}%`) : undefined,
    category ? eq(chatRoom.category, category) : undefined,
  );
  const since = new Date(Date.now() - activityWindowHours * HOUR_MS);
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({
        ...getTableColumns(chatRoom),
        memberCount:
          sql`CASE WHEN ${eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID)} THEN NULL ELSE (SELECT count(*)::int FROM ${chatRoomMember} WHERE ${and(eq(chatRoomMember.roomId, chatRoom.id), isNull(chatRoomMember.accountClosedAt))}) END`.mapWith(
            (value): number | null => Number(value),
          ),
        recentMessageCount: perRoomMessages(
          (roomMessages) =>
            sql`(SELECT count(*)::int FROM ${chatMessage} WHERE ${and(roomMessages, gte(chatMessage.createdAt, since))})`,
        ).mapWith(Number),
        lastMessageAt: perRoomMessages(
          (roomMessages) =>
            sql`(SELECT max(${chatMessage.createdAt}) FROM ${chatMessage} WHERE ${roomMessages})`,
        ).mapWith((value: Date | string): Date | null => new Date(value)),
      })
      .from(chatRoom)
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(chatRoom).where(where),
  ]);
  const items = rows.map(({ memberCount, recentMessageCount, lastMessageAt, ...room }) => ({
    ...toRoom(room),
    memberCount,
    recentMessageCount,
    lastMessageAt: lastMessageAt?.toISOString() ?? null,
  }));
  return { items, total: Number(n), page, limit };
}
