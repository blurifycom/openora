import { and, eq, isNull, or, gt } from 'drizzle-orm';
import type { AuditWritePort, Uuid, ClientMeta } from '@openora/core/contracts';
import { DrizzleService, withAdvisoryXactLock } from '@openora/core/server';
import { chatRoomMute } from '../../schema/index.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import {
  assertNotSelfModeration,
  expiryFrom,
  assertRoomModerator,
} from './assert-room-moderator.js';
import { retireLapsedRows } from './sweep-expired-moderation.js';

export type RoomMuteDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

export async function muteRoomMember(
  deps: RoomMuteDeps,
  {
    roomId,
    userId,
    moderatorId,
    durationSeconds = null,
    reason = '',
    ip,
    userAgent,
  }: {
    roomId: Uuid;
    userId: Uuid;
    moderatorId: Uuid;
    durationSeconds?: number | null;
    reason?: string;
  } & ClientMeta,
) {
  assertNotSelfModeration(moderatorId, userId);
  const expiresAt = expiryFrom(durationSeconds);
  await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      await assertRoomModerator(t, roomId, moderatorId, userId);
      const now = new Date();
      const targetMutes = and(
        eq(chatRoomMute.roomId, roomId),
        eq(chatRoomMute.userId, userId),
        isNull(chatRoomMute.liftedAt),
      );
      await retireLapsedRows(t, chatRoomMute, targetMutes, now);
      const [previous] = await t
        .update(chatRoomMute)
        .set({ liftedAt: now, liftedBy: moderatorId })
        .where(targetMutes)
        .returning({
          id: chatRoomMute.id,
          reason: chatRoomMute.reason,
          expiresAt: chatRoomMute.expiresAt,
        });
      const [created] = await t
        .insert(chatRoomMute)
        .values({ roomId, userId, mutedBy: moderatorId, reason, expiresAt })
        .returning({ id: chatRoomMute.id });
      await deps.audit.recordInTransaction(t, {
        actorId: moderatorId,
        actorType: 'player',
        action: 'chat.room.mute.created',
        resourceType: 'chat_room_mute',
        resourceId: created.id,
        before: previous
          ? {
              muteId: previous.id,
              reason: previous.reason,
              expiresAt: previous.expiresAt?.toISOString() ?? null,
            }
          : null,
        after: { roomId, userId, durationSeconds, reason },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }),
  );
  return { success: true } as const;
}

export async function unmuteRoomMember(
  deps: RoomMuteDeps,
  {
    roomId,
    userId,
    moderatorId,
    ip,
    userAgent,
  }: {
    roomId: Uuid;
    userId: Uuid;
    moderatorId: Uuid;
  } & ClientMeta,
) {
  await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      await assertRoomModerator(t, roomId, moderatorId, userId);
      const [lifted] = await t
        .update(chatRoomMute)
        .set({ liftedAt: new Date(), liftedBy: moderatorId })
        .where(
          and(
            eq(chatRoomMute.roomId, roomId),
            eq(chatRoomMute.userId, userId),
            isNull(chatRoomMute.liftedAt),
            or(isNull(chatRoomMute.expiresAt), gt(chatRoomMute.expiresAt, new Date())),
          ),
        )
        .returning({
          id: chatRoomMute.id,
          reason: chatRoomMute.reason,
          expiresAt: chatRoomMute.expiresAt,
        });
      if (!lifted) {
        return;
      }
      await deps.audit.recordInTransaction(t, {
        actorId: moderatorId,
        actorType: 'player',
        action: 'chat.room.mute.lifted',
        resourceType: 'chat_room_mute',
        resourceId: lifted.id,
        before: { reason: lifted.reason, expiresAt: lifted.expiresAt?.toISOString() ?? null },
        after: { roomId, userId },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }),
  );
  return { success: true } as const;
}
