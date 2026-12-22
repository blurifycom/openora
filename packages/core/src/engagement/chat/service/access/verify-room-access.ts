import { and, eq, isNull, or, gt, inArray } from 'drizzle-orm';
import { GLOBAL_CHAT_ROOM_ID } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import type { DrizzleTx } from '@openora/core/server';
import type { ChatRoom } from '../../contract/index.js';
import { platformScopesFor, roomReach } from '../../moderation/index.js';
import { chatRoom, chatRoomBan, chatPlatformBan, chatRoomMember } from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';
import {
  ChatRoomNotFoundError,
  ChatPlayerBannedError,
  ChatRoomNotMemberError,
} from '../shared/shared.errors.js';
import { isGlobalRoom } from './is-global-room.js';

export async function verifyRoomAccess(
  deps: ChatDeps,
  roomId: ChatRoom['id'],
  viewerId?: User['id'],
  tx?: DrizzleTx,
) {
  const db = tx ?? deps.drizzle.db;
  const [room] = await db
    .select()
    .from(chatRoom)
    .where(and(eq(chatRoom.id, roomId), isNull(chatRoom.deletedAt)))
    .limit(1);
  if (!room) {
    throw new ChatRoomNotFoundError(roomId);
  }
  if (viewerId) {
    const now = new Date();
    const [roomBan] = await db
      .select({ expiresAt: chatRoomBan.expiresAt })
      .from(chatRoomBan)
      .where(
        and(
          eq(chatRoomBan.roomId, roomId),
          eq(chatRoomBan.userId, viewerId),
          isNull(chatRoomBan.liftedAt),
          or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, now)),
        ),
      )
      .limit(1);
    if (roomBan) {
      throw new ChatPlayerBannedError(roomBan.expiresAt);
    }
    const [platformBan] = await db
      .select({ expiresAt: chatPlatformBan.expiresAt })
      .from(chatPlatformBan)
      .where(
        and(
          eq(chatPlatformBan.userId, viewerId),
          isNull(chatPlatformBan.liftedAt),
          or(isNull(chatPlatformBan.expiresAt), gt(chatPlatformBan.expiresAt, now)),
          or(
            inArray(chatPlatformBan.scope, platformScopesFor(roomReach(room))),
            and(eq(chatPlatformBan.scope, 'room'), eq(chatPlatformBan.roomId, roomId)),
          ),
        ),
      )
      .limit(1);
    if (platformBan) {
      throw new ChatPlayerBannedError(platformBan.expiresAt);
    }
  }
  if (!room.isPublic) {
    if (!viewerId) {
      throw new ChatRoomNotMemberError(roomId);
    }
    const [member] = await db
      .select({ id: chatRoomMember.id })
      .from(chatRoomMember)
      .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, viewerId)))
      .limit(1);
    if (!member) {
      throw new ChatRoomNotMemberError(roomId);
    }
  }
  return room;
}

export async function verifyChannelAccess(
  deps: ChatDeps,
  roomId: ChatRoom['id'] | null,
  viewerId?: User['id'],
) {
  if (roomId === null) {
    await verifyGlobalAccess(deps, viewerId);
    return null;
  }
  const room = await verifyRoomAccess(deps, roomId, viewerId);
  return isGlobalRoom(room) ? null : room.id;
}

export async function verifyGlobalAccess(deps: ChatDeps, viewerId?: User['id']) {
  if (!viewerId) {
    return;
  }
  const [platformBan] = await deps.drizzle.db
    .select({ expiresAt: chatPlatformBan.expiresAt })
    .from(chatPlatformBan)
    .where(
      and(
        eq(chatPlatformBan.userId, viewerId),
        isNull(chatPlatformBan.liftedAt),
        or(isNull(chatPlatformBan.expiresAt), gt(chatPlatformBan.expiresAt, new Date())),
        inArray(chatPlatformBan.scope, platformScopesFor('global')),
      ),
    )
    .limit(1);
  if (platformBan) {
    throw new ChatPlayerBannedError(platformBan.expiresAt);
  }
  await assertNotBannedFromGlobalRoom(deps, viewerId);
}

export async function assertNotBannedFromGlobalRoom(deps: ChatDeps, userId: User['id']) {
  const [roomBan] = await deps.drizzle.db
    .select({ expiresAt: chatRoomBan.expiresAt })
    .from(chatRoomBan)
    .innerJoin(chatRoom, eq(chatRoom.id, chatRoomBan.roomId))
    .where(
      and(
        eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID),
        eq(chatRoomBan.userId, userId),
        isNull(chatRoomBan.liftedAt),
        or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, new Date())),
      ),
    )
    .limit(1);
  if (roomBan) {
    throw new ChatPlayerBannedError(roomBan.expiresAt);
  }
}
