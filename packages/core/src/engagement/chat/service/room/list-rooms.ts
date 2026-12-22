import { and, eq, isNull, asc, or, gt, inArray, desc, ilike, count } from 'drizzle-orm';
import type { User } from '@openora/core/pam/schema/identity';
import { serializeRow, pageToOffset } from '@openora/core/server';
import type { SortOrder, ChatRoom } from '../../contract/index.js';
import { platformScopesFor, roomReach } from '../../moderation/index.js';
import { chatRoom, chatRoomMember, chatRoomBan, chatPlatformBan } from '../../schema/index.js';
import { verifyRoomAccess } from '../access/verify-room-access.js';
import type { ChatDeps } from '../shared/deps.js';
import { toRoom } from './room.mappers.js';

export function latestExpiry(expiries: (Date | null)[]) {
  const times = expiries.flatMap((expiry) => (expiry ? [expiry.getTime()] : []));
  return times.length === 0 || times.length < expiries.length ? null : new Date(Math.max(...times));
}

export async function listRooms(deps: ChatDeps, viewerId?: User['id']) {
  const publicRooms = await deps.drizzle.db
    .select()
    .from(chatRoom)
    .where(
      and(eq(chatRoom.isPublic, true), eq(chatRoom.kind, 'standard'), isNull(chatRoom.deletedAt)),
    )
    .orderBy(asc(chatRoom.createdAt));

  if (!viewerId) {
    return publicRooms.map(toRoom);
  }

  const memberIds = await deps.drizzle.db
    .select({ roomId: chatRoomMember.roomId })
    .from(chatRoomMember)
    .where(eq(chatRoomMember.userId, viewerId));

  const now = new Date();
  const bans = await deps.drizzle.db
    .select({ roomId: chatRoomBan.roomId, expiresAt: chatRoomBan.expiresAt })
    .from(chatRoomBan)
    .where(
      and(
        eq(chatRoomBan.userId, viewerId),
        isNull(chatRoomBan.liftedAt),
        or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, now)),
      ),
    );
  const bannedPrivateIds = bans.map((ban) => ban.roomId);
  const platformBans = await deps.drizzle.db
    .select({
      scope: chatPlatformBan.scope,
      roomId: chatPlatformBan.roomId,
      expiresAt: chatPlatformBan.expiresAt,
    })
    .from(chatPlatformBan)
    .where(
      and(
        eq(chatPlatformBan.userId, viewerId),
        isNull(chatPlatformBan.liftedAt),
        or(isNull(chatPlatformBan.expiresAt), gt(chatPlatformBan.expiresAt, now)),
      ),
    );

  const privateRooms = await deps.drizzle.db
    .select()
    .from(chatRoom)
    .where(
      and(
        eq(chatRoom.isPublic, false),
        eq(chatRoom.kind, 'standard'),
        isNull(chatRoom.deletedAt),
        inArray(
          chatRoom.id,
          memberIds.map((r) => r.roomId),
        ),
      ),
    )
    .orderBy(asc(chatRoom.createdAt));

  const privateBannedRooms = bannedPrivateIds.length
    ? await deps.drizzle.db
        .select()
        .from(chatRoom)
        .where(
          and(
            eq(chatRoom.isPublic, false),
            eq(chatRoom.kind, 'standard'),
            isNull(chatRoom.deletedAt),
            inArray(chatRoom.id, bannedPrivateIds),
          ),
        )
    : [];
  const uniqueRooms = [...publicRooms, ...privateRooms, ...privateBannedRooms].filter(
    (room, index, rows) => rows.findIndex((candidate) => candidate.id === room.id) === index,
  );
  return uniqueRooms.map((room) => {
    const scopes = platformScopesFor(roomReach(room));
    const expiries = [
      ...bans.filter((ban) => ban.roomId === room.id),
      ...platformBans.filter((ban) =>
        ban.scope === 'room' ? ban.roomId === room.id : scopes.includes(ban.scope),
      ),
    ].map((ban) => ban.expiresAt);
    return serializeRow(
      {
        ...room,
        isBanned: expiries.length > 0,
        bannedUntil: latestExpiry(expiries),
      },
      { dateFields: ['createdAt', 'bannedUntil', 'scheduledDeletionAt'] },
    );
  });
}

export async function listModeratedRooms(
  deps: ChatDeps,
  {
    viewerId,
    page,
    limit,
    name,
    sortBy,
    sortOrder,
  }: {
    viewerId: User['id'];
    page: number;
    limit: number;
    name?: string;
    sortBy: 'name' | 'createdAt';
    sortOrder: SortOrder;
  },
) {
  const dir = sortOrder === 'asc' ? asc : desc;
  const col = sortBy === 'name' ? chatRoom.name : chatRoom.createdAt;
  const where = and(
    eq(chatRoomMember.userId, viewerId),
    inArray(chatRoomMember.role, ['owner', 'moderator']),
    isNull(chatRoom.deletedAt),
    name ? ilike(chatRoom.name, `%${name}%`) : undefined,
  );
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({ room: chatRoom })
      .from(chatRoomMember)
      .innerJoin(chatRoom, eq(chatRoom.id, chatRoomMember.roomId))
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db
      .select({ n: count() })
      .from(chatRoomMember)
      .innerJoin(chatRoom, eq(chatRoom.id, chatRoomMember.roomId))
      .where(where),
  ]);
  return { items: rows.map(({ room }) => toRoom(room)), total: Number(n), page, limit };
}

export async function getRoom(
  deps: ChatDeps,
  { roomId, viewerId }: { roomId: ChatRoom['id']; viewerId?: User['id'] },
) {
  const room = await verifyRoomAccess(deps, roomId, viewerId);
  return toRoom(room);
}
