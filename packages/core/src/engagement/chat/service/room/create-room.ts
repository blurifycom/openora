import { eq, and, isNull, ne } from 'drizzle-orm';
import { type ClientMeta, GLOBAL_CHAT_ROOM_ID } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { uniqueConstraintName, findOneOrThrow, withAdvisoryXactLock } from '@openora/core/server';
import type { ChatRoomCategory, ChatRoom } from '../../contract/index.js';
import {
  chatRoom,
  chatRoomConfiguration,
  chatRoomMember,
  chatRoomInvite,
} from '../../schema/index.js';
import { expirePendingInvites, emitExpiredInvites } from '../membership/expire-pending-invites.js';
import type { ChatDeps } from '../shared/deps.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import { ChatRoomNotFoundError } from '../shared/shared.errors.js';
import { generateJoinCode } from './generate-join-code.js';
import { ChatRoomSlugConflictError, ChatRoomProtectedError } from './room.errors.js';
import { toRoom } from './room.mappers.js';

export async function createRoom(
  deps: ChatDeps,
  {
    name,
    slug,
    category,
    actorId,
    ip,
    userAgent,
  }: {
    name: string;
    slug: string;
    category: ChatRoomCategory;
    actorId?: User['id'];
  } & ClientMeta,
) {
  let record: typeof chatRoom.$inferSelect;
  try {
    record = await deps.drizzle.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: chatRoom.id })
        .from(chatRoom)
        .where(eq(chatRoom.slug, slug))
        .limit(1);
      if (existing) {
        throw new ChatRoomSlugConflictError();
      }
      const [created] = await tx
        .insert(chatRoom)
        .values({ name, slug, category, joinCode: generateJoinCode() })
        .returning();
      await tx.insert(chatRoomConfiguration).values({ roomId: created.id });
      if (actorId) {
        await tx.insert(chatRoomMember).values({
          roomId: created.id,
          userId: actorId,
          role: 'owner',
          roleAssignedAt: new Date(),
        });
      }
      return created;
    });
  } catch (error) {
    if (uniqueConstraintName(error) === 'chat_room_slug_key') {
      throw new ChatRoomSlugConflictError();
    }
    throw error;
  }
  deps.events.emit('chat.room.created', {
    roomId: record.id,
    name,
    slug,
    category,
    actorId,
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  return toRoom(record);
}

export async function updateRoom(
  deps: ChatDeps,
  {
    id,
    name,
    slug,
    category,
    actorId,
    ip,
    userAgent,
  }: {
    id: ChatRoom['id'];
    name?: string;
    slug?: string;
    category?: ChatRoomCategory;
    actorId?: User['id'];
  } & ClientMeta,
) {
  const existing = findOneOrThrow(
    await deps.drizzle.db
      .select()
      .from(chatRoom)
      .where(and(eq(chatRoom.id, id), isNull(chatRoom.deletedAt)))
      .limit(1),
    new ChatRoomNotFoundError(id),
  );
  if (slug !== undefined && slug !== existing.slug && existing.slug === GLOBAL_CHAT_ROOM_ID) {
    throw new ChatRoomProtectedError();
  }
  if (slug !== undefined) {
    const [clash] = await deps.drizzle.db
      .select({ id: chatRoom.id })
      .from(chatRoom)
      .where(and(eq(chatRoom.slug, slug), ne(chatRoom.id, id)))
      .limit(1);
    if (clash) {
      throw new ChatRoomSlugConflictError();
    }
  }
  const patch: Partial<typeof chatRoom.$inferInsert> = {};
  if (name !== undefined) {
    patch.name = name;
  }
  if (slug !== undefined) {
    patch.slug = slug;
  }
  if (category !== undefined) {
    patch.category = category;
  }
  let updated: typeof chatRoom.$inferSelect;
  try {
    updated = findOneOrThrow(
      await deps.drizzle.db
        .update(chatRoom)
        .set(patch)
        .where(and(eq(chatRoom.id, id), isNull(chatRoom.deletedAt)))
        .returning(),
      new ChatRoomNotFoundError(id),
    );
  } catch (error) {
    if (uniqueConstraintName(error) === 'chat_room_slug_key') {
      throw new ChatRoomSlugConflictError();
    }
    throw error;
  }
  deps.events.emit('chat.room.updated', {
    roomId: id,
    actorId,
    before: { name: existing.name, slug: existing.slug, category: existing.category },
    after: { name: updated.name, slug: updated.slug, category: updated.category },
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  return toRoom(updated);
}

export async function deleteRoom(
  deps: ChatDeps,
  id: ChatRoom['id'],
  actorId?: User['id'],
  meta?: ClientMeta,
) {
  const existing = findOneOrThrow(
    await deps.drizzle.db
      .select({ slug: chatRoom.slug, kind: chatRoom.kind })
      .from(chatRoom)
      .where(and(eq(chatRoom.id, id), isNull(chatRoom.deletedAt)))
      .limit(1),
    new ChatRoomNotFoundError(id),
  );
  if (existing.slug === GLOBAL_CHAT_ROOM_ID || existing.kind === 'context') {
    throw new ChatRoomProtectedError();
  }
  const { deleted, expired } = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(id), async () => {
      const deleted = findOneOrThrow(
        await t
          .update(chatRoom)
          .set({ deletedAt: new Date() })
          .where(and(eq(chatRoom.id, id), isNull(chatRoom.deletedAt)))
          .returning({
            id: chatRoom.id,
            name: chatRoom.name,
            slug: chatRoom.slug,
            category: chatRoom.category,
          }),
        new ChatRoomNotFoundError(id),
      );
      return { deleted, expired: await expirePendingInvites(t, eq(chatRoomInvite.roomId, id)) };
    }),
  );
  emitExpiredInvites(deps.events, expired, { ...meta, actorId });
  deps.events.emit('chat.room.deleted', {
    roomId: id,
    actorId,
    before: { name: deleted.name, slug: deleted.slug, category: deleted.category },
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return { success: true } as const;
}
