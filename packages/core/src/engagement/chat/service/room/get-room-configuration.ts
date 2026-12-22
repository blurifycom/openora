import { eq, and, inArray } from 'drizzle-orm';
import type { ClientMeta } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { type DrizzleDb, type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import type { ChatRoom, RoomPostingConfigurationInput } from '../../contract/index.js';
import { chatRoomConfiguration, chatRoomInvite, chatRoomMember } from '../../schema/index.js';
import { emitAccessRefused } from '../access/emit-access-refused.js';
import { verifyRoomAccess } from '../access/verify-room-access.js';
import { expirePendingInvites, emitExpiredInvites } from '../membership/expire-pending-invites.js';
import { roomRole } from '../membership/list-room-users.js';
import { assertRoomModerator } from '../moderation/assert-room-moderator.js';
import type { ChatDeps } from '../shared/deps.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import { ChatRoomNotModeratorError } from '../shared/shared.errors.js';
import { adminRoomWrite } from './admin-room-write.js';
import { ChatRoomConfigurationNotFoundError } from './room.errors.js';
import { toConfiguration } from './room.mappers.js';
import type { AuditActorType } from './room.types.js';

type ChatRoomConfigurationSettings = ReturnType<typeof configurationSettings>;

function configurationSettings(record: typeof chatRoomConfiguration.$inferSelect) {
  const {
    id: _id,
    roomId: _roomId,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...settings
  } = record;
  return settings;
}

async function findRoomConfiguration(db: DrizzleDb | DrizzleTx, roomId: ChatRoom['id']) {
  const [config] = await db
    .select()
    .from(chatRoomConfiguration)
    .where(eq(chatRoomConfiguration.roomId, roomId))
    .limit(1);
  return config;
}

export async function getRoomConfiguration(
  deps: ChatDeps,
  roomId: ChatRoom['id'],
  viewerId?: User['id'],
) {
  await verifyRoomAccess(deps, roomId, viewerId);
  const existing = await findRoomConfiguration(deps.drizzle.db, roomId);
  if (existing) {
    return toConfiguration(existing);
  }
  await deps.drizzle.db
    .insert(chatRoomConfiguration)
    .values({ roomId })
    .onConflictDoNothing({ target: chatRoomConfiguration.roomId });
  const config = await findRoomConfiguration(deps.drizzle.db, roomId);
  if (!config) {
    throw new ChatRoomConfigurationNotFoundError(roomId);
  }
  return toConfiguration(config);
}

export async function updateRoomConfiguration(
  deps: ChatDeps,
  {
    roomId,
    actorId,
    ip,
    userAgent,
    ...patch
  }: {
    roomId: ChatRoom['id'];
    actorId: User['id'];
    slowMode?: boolean;
    slowModeSeconds?: number;
    readOnlyMode?: boolean;
    onlyInvitedCanJoin?: boolean;
    lockRoom?: boolean;
    moderatorInvite?: boolean;
  } & ClientMeta,
) {
  await assertRoomModerator(deps.drizzle.db, roomId, actorId);
  const updated = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, chatRoomLockKey(roomId), async () => {
      const before = await findRoomConfiguration(tx, roomId);
      const moderatorInviteBefore = before?.moderatorInvite ?? false;
      if (
        patch.moderatorInvite !== undefined &&
        patch.moderatorInvite !== moderatorInviteBefore &&
        (await roomRole(tx, roomId, actorId)) !== 'owner'
      ) {
        return null;
      }
      const after = await upsertRoomConfiguration(deps, tx, {
        roomId,
        actorId,
        actorType: 'player',
        patch,
        ip,
        userAgent,
      });
      const expired =
        moderatorInviteBefore && !after.moderatorInvite
          ? await expirePendingInvites(
              tx,
              and(
                eq(chatRoomInvite.roomId, roomId),
                inArray(
                  chatRoomInvite.inviterId,
                  tx
                    .select({ userId: chatRoomMember.userId })
                    .from(chatRoomMember)
                    .where(
                      and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.role, 'moderator')),
                    ),
                ),
              ),
            )
          : [];
      return { config: after, expired };
    }),
  );
  if (!updated) {
    await emitAccessRefused(deps.accounts, deps.events, {
      actorId,
      resource: 'chat.room_configuration',
      action: 'update',
      ip,
      userAgent,
    });
    throw new ChatRoomNotModeratorError(roomId);
  }
  emitExpiredInvites(deps.events, updated.expired, {
    actorId,
    actorPlayerId:
      updated.expired.length > 0
        ? await deps.identityReader.getPlayerIdByUserIdSafe(actorId)
        : null,
    ip,
    userAgent,
  });
  return toConfiguration(updated.config);
}

export async function adminUpdateRoomConfiguration(
  deps: ChatDeps,
  {
    roomId,
    actorId,
    ip,
    userAgent,
    ...patch
  }: RoomPostingConfigurationInput & { actorId: User['id'] } & ClientMeta,
) {
  const config = await adminRoomWrite(deps, roomId, (tx) =>
    upsertRoomConfiguration(deps, tx, {
      roomId,
      actorId,
      actorType: 'admin',
      patch,
      ip,
      userAgent,
    }),
  );
  return toConfiguration(config);
}

async function upsertRoomConfiguration(
  deps: ChatDeps,
  tx: DrizzleTx,
  {
    roomId,
    actorId,
    actorType,
    patch,
    ip,
    userAgent,
  }: {
    roomId: ChatRoom['id'];
    actorId: User['id'];
    actorType: AuditActorType;
    patch: Partial<ChatRoomConfigurationSettings>;
  } & ClientMeta,
) {
  return withAdvisoryXactLock(tx, `chat-room-configuration:${roomId}`, async () => {
    const before = await findRoomConfiguration(tx, roomId);
    const [after] = await tx
      .insert(chatRoomConfiguration)
      .values({ roomId, ...patch, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: chatRoomConfiguration.roomId,
        set: { ...patch, updatedAt: new Date() },
      })
      .returning();
    const beforeSettings = before ? configurationSettings(before) : null;
    const afterSettings = configurationSettings(after);
    if (JSON.stringify(beforeSettings) !== JSON.stringify(afterSettings)) {
      await deps.audit.recordInTransaction(tx, {
        actorId,
        actorType,
        action: 'chat.room.configuration.updated',
        resourceType: 'chat_room_configuration',
        resourceId: after.id,
        before: beforeSettings ? { roomId, ...beforeSettings } : null,
        after: { roomId, ...afterSettings },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }
    return after;
  });
}
