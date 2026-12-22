import { and, eq, isNull, count } from 'drizzle-orm';
import type { ClientMeta } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import {
  findOneOrThrow,
  assertOwnership,
  withAdvisoryXactLock,
  mapConcurrent,
  isUniqueConstraintViolation,
} from '@openora/core/server';
import { MAX_PRIVATE_ROOMS_PER_PLAYER } from '../../contract/constants.js';
import type { ChatRoom } from '../../contract/index.js';
import {
  chatRoom,
  chatRoomMember,
  chatRoomInvite,
  chatRoomConfiguration,
} from '../../schema/index.js';
import { expirePendingInvites, emitExpiredInvites } from '../membership/expire-pending-invites.js';
import type { ChatDeps } from '../shared/deps.js';
import { chatLocks } from '../shared/chat-locks.js';
import { ChatRoomNotFoundError } from '../shared/shared.errors.js';
import {
  ROOM_REVOKE_CONCURRENCY,
  revokeChannelBestEffort,
} from '../stream/revoke-channel-best-effort.js';
import { updateRoom } from './create-room.js';
import { generateJoinCode, generatePrivateRoomSlug } from './generate-join-code.js';
import { ChatRoomOwnershipError, ChatRoomLimitReachedError } from './room.errors.js';
import { toRoom } from './room.mappers.js';

export async function updatePrivateRoom(
  deps: ChatDeps,
  {
    id,
    name,
    actorId,
    ip,
    userAgent,
  }: {
    id: ChatRoom['id'];
    name: string;
    actorId: User['id'];
  } & ClientMeta,
) {
  const room = findOneOrThrow(
    await deps.drizzle.db
      .select()
      .from(chatRoom)
      .where(and(eq(chatRoom.id, id), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)))
      .limit(1),
    new ChatRoomNotFoundError(id),
  );
  if (!room.creatorId) {
    throw new ChatRoomOwnershipError();
  }
  assertOwnership(room.creatorId, actorId, new ChatRoomOwnershipError());
  return updateRoom(deps, { id, name, actorId, ip, userAgent });
}

export async function deletePrivateRoom(
  deps: ChatDeps,
  {
    roomId,
    userId,
    ip,
    userAgent,
  }: {
    roomId: ChatRoom['id'];
    userId: User['id'];
  } & ClientMeta,
) {
  const deletedAt = new Date();
  const deleted = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatLocks.room(roomId), async () => {
      const room = findOneOrThrow(
        await t
          .select()
          .from(chatRoom)
          .where(
            and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)),
          )
          .limit(1),
        new ChatRoomNotFoundError(roomId),
      );
      if (!room.creatorId) {
        throw new ChatRoomOwnershipError();
      }
      assertOwnership(room.creatorId, userId, new ChatRoomOwnershipError());
      const members = await t
        .select({ userId: chatRoomMember.userId })
        .from(chatRoomMember)
        .where(eq(chatRoomMember.roomId, roomId));
      const updated = await t
        .update(chatRoom)
        .set({ deletedAt })
        .where(and(eq(chatRoom.id, roomId), isNull(chatRoom.deletedAt)))
        .returning({ id: chatRoom.id });
      if (updated.length !== 1) {
        return null;
      }
      const expired = await expirePendingInvites(t, eq(chatRoomInvite.roomId, roomId));
      return { room, members, expired };
    }),
  );
  if (!deleted) {
    throw new ChatRoomNotFoundError(roomId);
  }
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  emitExpiredInvites(deps.events, deleted.expired, {
    actorId: userId,
    actorPlayerId: playerId,
    ip,
    userAgent,
  });
  deps.events.emit('chat.private_room.deleted', {
    roomId,
    creatorId: userId,
    playerId,
    before: {
      name: deleted.room.name,
      slug: deleted.room.slug,
      category: deleted.room.category,
    },
    after: { deletedAt: deletedAt.toISOString() },
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  await mapConcurrent(deleted.members, ROOM_REVOKE_CONCURRENCY, ({ userId: memberId }) =>
    revokeChannelBestEffort(deps.transport, memberId, roomId),
  );
  return { success: true } as const;
}

export async function createPrivateRoom(
  deps: ChatDeps,
  {
    userId,
    name,
    ip,
    userAgent,
  }: {
    userId: User['id'];
    name: string;
  } & ClientMeta,
) {
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const record = await insertPrivateRoom(deps, { userId, name, attempt: 1 });
  deps.events.emit('chat.private_room.created', {
    roomId: record.id,
    creatorId: userId,
    playerId,
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  return toRoom(record);
}

async function insertPrivateRoom(
  deps: ChatDeps,
  { userId, name, attempt }: { userId: User['id']; name: string; attempt: number },
): Promise<typeof chatRoom.$inferSelect> {
  const joinCode = generateJoinCode();
  const slug = generatePrivateRoomSlug(joinCode);
  try {
    return await deps.drizzle.db.transaction((t) =>
      withAdvisoryXactLock(t, userId, async () => {
        const [{ total }] = await t
          .select({ total: count() })
          .from(chatRoom)
          .where(
            and(
              eq(chatRoom.creatorId, userId),
              eq(chatRoom.isPublic, false),
              isNull(chatRoom.deletedAt),
            ),
          );
        if (Number(total) >= MAX_PRIVATE_ROOMS_PER_PLAYER) {
          throw new ChatRoomLimitReachedError();
        }

        const [room] = await t
          .insert(chatRoom)
          .values({
            name,
            slug,
            category: 'private-channels',
            isPublic: false,
            joinCode,
            creatorId: userId,
          })
          .returning();
        await t.insert(chatRoomConfiguration).values({ roomId: room.id });
        await t
          .insert(chatRoomMember)
          .values({ roomId: room.id, userId, role: 'owner', roleAssignedAt: new Date() })
          .onConflictDoNothing();
        return room;
      }),
    );
  } catch (e) {
    if (attempt < 3 && isUniqueConstraintViolation(e)) {
      return insertPrivateRoom(deps, { userId, name, attempt: attempt + 1 });
    }
    throw e;
  }
}
