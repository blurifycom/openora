import { and, eq, isNull, or, gt } from 'drizzle-orm';
import type {
  AuditWritePort,
  RealtimeTransport,
  IdentityReader,
  Uuid,
  ClientMeta,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus, withAdvisoryXactLock } from '@openora/core/server';
import { chatRoomBan, chatRoomMember } from '../../schema/index.js';
import {
  expireInvitesInvolving,
  emitExpiredInvites,
} from '../membership/expire-pending-invites.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import { revokeRoomChannelBestEffort } from '../stream/revoke-channel-best-effort.js';
import {
  assertNotSelfModeration,
  expiryFrom,
  assertRoomModerator,
} from './assert-room-moderator.js';
import { retireLapsedRows } from './sweep-expired-moderation.js';

export type RoomBanDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  transport: RealtimeTransport;
  identityReader: Pick<IdentityReader, 'getPlayerIdByUserIdSafe'>;
};

export async function banMember(
  deps: RoomBanDeps,
  {
    moderatorId,
    roomId,
    userId,
    durationSeconds = null,
    reason = '',
    ip,
    userAgent,
  }: {
    moderatorId: Uuid;
    roomId: Uuid;
    userId: Uuid;
    durationSeconds?: number | null;
    reason?: string;
  } & ClientMeta,
) {
  assertNotSelfModeration(moderatorId, userId);
  const expiresAt = expiryFrom(durationSeconds);
  const { replaced, expired } = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatRoomLockKey(roomId), async () => {
      await assertRoomModerator(t, roomId, moderatorId, userId);
      const now = new Date();
      const targetBans = and(
        eq(chatRoomBan.roomId, roomId),
        eq(chatRoomBan.userId, userId),
        isNull(chatRoomBan.liftedAt),
      );
      await retireLapsedRows(t, chatRoomBan, targetBans, now);
      const [previous] = await t
        .update(chatRoomBan)
        .set({ liftedAt: now, liftedBy: moderatorId })
        .where(targetBans)
        .returning({ id: chatRoomBan.id, expiresAt: chatRoomBan.expiresAt });
      await t.insert(chatRoomBan).values({ roomId, userId, bannedBy: moderatorId, expiresAt });
      await t
        .delete(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)));
      return {
        replaced: previous
          ? { banId: previous.id, expiresAt: previous.expiresAt?.toISOString() ?? null }
          : null,
        expired: await expireInvitesInvolving(t, userId, roomId),
      };
    }),
  );
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(moderatorId);
  emitExpiredInvites(deps.events, expired, {
    actorId: moderatorId,
    actorPlayerId: playerId,
    ip,
    userAgent,
  });
  deps.events.emit('chat.room.member.banned', {
    roomId,
    userId,
    bannedBy: moderatorId,
    playerId,
    reason,
    expiresAt: expiresAt?.toISOString() ?? null,
    replaced,
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  await revokeRoomChannelBestEffort(deps.drizzle.db, deps.transport, userId, roomId);
  return { success: true } as const;
}

export async function unbanMember(
  deps: RoomBanDeps,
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
      await assertRoomModerator(t, roomId, moderatorId);
      const [lifted] = await t
        .update(chatRoomBan)
        .set({ liftedAt: new Date(), liftedBy: moderatorId })
        .where(
          and(
            eq(chatRoomBan.roomId, roomId),
            eq(chatRoomBan.userId, userId),
            isNull(chatRoomBan.liftedAt),
            or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, new Date())),
          ),
        )
        .returning({ id: chatRoomBan.id, expiresAt: chatRoomBan.expiresAt });
      if (!lifted) {
        return;
      }
      await deps.audit.recordInTransaction(t, {
        actorId: moderatorId,
        actorType: 'player',
        action: 'chat.room.member.unbanned',
        resourceType: 'chat_room_ban',
        resourceId: lifted.id,
        before: { expiresAt: lifted.expiresAt?.toISOString() ?? null },
        after: { roomId, userId },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }),
  );
  return { success: true } as const;
}
