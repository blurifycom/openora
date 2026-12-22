import { and, eq, isNull, or, inArray, gt, desc } from 'drizzle-orm';
import type {
  Uuid,
  AuditWritePort,
  RealtimeTransport,
  ChatModerationRoomId,
  ClientMeta,
  ChatPlatformBan,
  ChatModerationScope,
} from '@openora/core/contracts';
import {
  DrizzleService,
  type EventBus,
  withAdvisoryXactLock,
  mapConcurrent,
  serializeRow,
} from '@openora/core/server';
import {
  type ModerationTarget,
  resolveModerationTarget,
  platformScopesFor,
} from '../../moderation/index.js';
import { chatPlatformBan, chatRoomMember, chatRoom } from '../../schema/index.js';
import { retireLapsedRows } from './sweep-expired-moderation.js';
import {
  expireInvitesInvolving,
  emitExpiredInvites,
} from '../membership/expire-pending-invites.js';
import { chatLogger } from '../shared/chat-logger.js';
import { chatPlatformBanLockKey } from '../shared/chat-room-lock-key.js';
import {
  ROOM_REVOKE_CONCURRENCY,
  revokeChannelBestEffort,
} from '../stream/revoke-channel-best-effort.js';
import { expiryFrom } from './assert-room-moderator.js';

function activeBanFilter(userId: Uuid, target: ModerationTarget) {
  return and(
    eq(chatPlatformBan.userId, userId),
    eq(chatPlatformBan.scope, target.scope),
    target.roomId ? eq(chatPlatformBan.roomId, target.roomId) : isNull(chatPlatformBan.roomId),
    isNull(chatPlatformBan.liftedAt),
  );
}

export type BanDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  transport?: RealtimeTransport;
};

export async function banPlayer(
  deps: BanDeps,
  {
    userId,
    roomId,
    durationSeconds,
    reason,
    actorId,
    ip,
    userAgent,
  }: {
    userId: Uuid;
    roomId: ChatModerationRoomId;
    durationSeconds: number | null;
    reason: string;
    actorId: Uuid;
  } & ClientMeta,
) {
  const target = await resolveModerationTarget(deps.drizzle.db, roomId, { validate: true });
  const expiresAt = expiryFrom(durationSeconds);
  const expired = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatPlatformBanLockKey(userId), async () => {
      const now = new Date();
      await retireLapsedRows(t, chatPlatformBan, activeBanFilter(userId, target), now);
      const [previous] = await t
        .update(chatPlatformBan)
        .set({ liftedAt: now, liftedBy: actorId })
        .where(activeBanFilter(userId, target))
        .returning({
          id: chatPlatformBan.id,
          reason: chatPlatformBan.reason,
          expiresAt: chatPlatformBan.expiresAt,
        });
      const [created] = await t
        .insert(chatPlatformBan)
        .values({
          userId,
          bannedBy: actorId,
          roomId: target.roomId,
          scope: target.scope,
          reason,
          expiresAt,
        })
        .returning({ id: chatPlatformBan.id });
      await deps.audit.recordInTransaction(t, {
        actorId,
        actorType: 'admin',
        action: 'chat.platform_ban.created',
        resourceType: 'chat_platform_ban',
        resourceId: created.id,
        before: previous
          ? {
              banId: previous.id,
              reason: previous.reason,
              expiresAt: previous.expiresAt?.toISOString() ?? null,
            }
          : null,
        after: {
          userId,
          scope: target.scope,
          roomId: target.roomId,
          reason,
          expiresAt: expiresAt?.toISOString() ?? null,
        },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      return platformScopesFor('private').includes(target.scope)
        ? expireInvitesInvolving(t, userId)
        : [];
    }),
  );
  emitExpiredInvites(deps.events, expired, { actorId, ip, userAgent });
  await roomsToRevoke(deps, userId, target)
    .then((roomIds) => revokeBannedChannels(deps, userId, roomIds))
    .catch((err: unknown) => {
      chatLogger.error({ err, userId, scope: target.scope }, 'chat ban channel revoke failed');
    });
  return { success: true } as const;
}

async function roomsToRevoke(
  deps: BanDeps,
  userId: Uuid,
  target: ModerationTarget,
): Promise<(Uuid | null)[]> {
  if (target.scope !== '__all_public' && target.scope !== '__all') {
    return [target.roomId];
  }
  const memberRoomIds = deps.drizzle.db
    .select({ roomId: chatRoomMember.roomId })
    .from(chatRoomMember)
    .where(eq(chatRoomMember.userId, userId));
  const rooms = await deps.drizzle.db
    .select({ id: chatRoom.id })
    .from(chatRoom)
    .where(
      and(
        isNull(chatRoom.deletedAt),
        target.scope === '__all'
          ? or(eq(chatRoom.isPublic, true), inArray(chatRoom.id, memberRoomIds))
          : eq(chatRoom.isPublic, true),
      ),
    );
  return [null, ...rooms.map(({ id }) => id)];
}

async function revokeBannedChannels(deps: BanDeps, userId: Uuid, roomIds: (Uuid | null)[]) {
  await mapConcurrent(roomIds, ROOM_REVOKE_CONCURRENCY, (roomId) =>
    revokeChannelBestEffort(deps.transport, userId, roomId),
  );
}

export async function unbanPlayer(
  deps: BanDeps,
  {
    userId,
    roomId,
    actorId,
    ip,
    userAgent,
  }: { userId: Uuid; roomId: ChatModerationRoomId; actorId: Uuid } & ClientMeta,
) {
  const target = await resolveModerationTarget(deps.drizzle.db, roomId, { validate: false });
  await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatPlatformBanLockKey(userId), async () => {
      const liftedAt = new Date();
      const [lifted] = await t
        .update(chatPlatformBan)
        .set({ liftedAt, liftedBy: actorId })
        .where(
          and(
            activeBanFilter(userId, target),
            or(isNull(chatPlatformBan.expiresAt), gt(chatPlatformBan.expiresAt, liftedAt)),
          ),
        )
        .returning({
          id: chatPlatformBan.id,
          reason: chatPlatformBan.reason,
          expiresAt: chatPlatformBan.expiresAt,
        });
      if (!lifted) {
        return;
      }
      await deps.audit.recordInTransaction(t, {
        actorId,
        actorType: 'admin',
        action: 'chat.platform_ban.lifted',
        resourceType: 'chat_platform_ban',
        resourceId: lifted.id,
        before: { reason: lifted.reason, expiresAt: lifted.expiresAt?.toISOString() ?? null },
        after: { userId, scope: target.scope, roomId: target.roomId },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }),
  );
  return { success: true } as const;
}

export async function listPlayerBans(
  deps: BanDeps,
  userIds?: readonly Uuid[],
): Promise<ChatPlatformBan[]> {
  const rows = await deps.drizzle.db
    .select({
      id: chatPlatformBan.id,
      userId: chatPlatformBan.userId,
      roomId: chatPlatformBan.roomId,
      scope: chatPlatformBan.scope,
      reason: chatPlatformBan.reason,
      createdAt: chatPlatformBan.createdAt,
      liftedAt: chatPlatformBan.liftedAt,
      bannedUntil: chatPlatformBan.expiresAt,
    })
    .from(chatPlatformBan)
    .where(
      and(
        isNull(chatPlatformBan.liftedAt),
        or(isNull(chatPlatformBan.expiresAt), gt(chatPlatformBan.expiresAt, new Date())),
        userIds ? inArray(chatPlatformBan.userId, userIds) : undefined,
      ),
    )
    .orderBy(desc(chatPlatformBan.createdAt));
  return rows.map((row) => ({
    ...serializeRow(row, { dateFields: ['createdAt', 'liftedAt', 'bannedUntil'] }),
    scope: row.scope as ChatModerationScope,
  }));
}
