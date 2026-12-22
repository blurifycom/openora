import { sql, and, eq } from 'drizzle-orm';
import {
  type Account,
  type Uuid,
  isPlayRefused,
  type ClientMeta,
  type AccountReadOptions,
} from '@openora/core/contracts';
import { withAdvisoryXactLock, withAdvisoryXactLocks, serializeRow } from '@openora/core/server';
import { UNKNOWN_PLAYER_USERNAME } from '../../contract/constants.js';
import {
  chatRoom,
  chatRoomConfiguration,
  chatRoomMember,
  chatRoomInvite,
} from '../../schema/index.js';
import { emitAccessRefused } from '../access/emit-access-refused.js';
import { chatLocks } from '../shared/chat-locks.js';
import {
  ChatRoomNotFoundError,
  ChatRoomLockedError,
  ChatRoomBannedError,
} from '../shared/shared.errors.js';
import { expirePendingInvites, emitExpiredInvites } from './expire-pending-invites.js';
import {
  type InviteDb,
  invitingRole,
  aliveInvitableRoom,
  type InviteAction,
  INVITE_AUDIT_RESOURCE,
  hasActivePlatformBan,
  isInvitablePlayer,
  inviteStatuses,
  hasActiveBlock,
} from './live-invite.js';
import {
  ChatRoomInviteForbiddenError,
  ChatRoomInviteSelfError,
  ChatRoomInviteeNotPlayerError,
  ChatRoomInviteeAlreadyMemberError,
  ChatRoomInviteeBannedError,
  ChatRoomInvitePendingError,
} from './membership.errors.js';
import type { RoomInviteDeps } from './room-invite-deps.js';

const isExcluded = (account: Account | undefined) => !account || account.excluded;

async function isInviteePlayRefused(deps: RoomInviteDeps, userId: Uuid) {
  return deps.playEligibility ? isPlayRefused(deps.playEligibility, userId) : false;
}

async function invitingRoom(db: InviteDb, actorId: Uuid, roomId: Uuid) {
  const [room] = await db
    .select({
      name: chatRoom.name,
      canInvite: sql<boolean>`coalesce(${invitingRole}, false)`,
      lockRoom: chatRoomConfiguration.lockRoom,
    })
    .from(chatRoom)
    .innerJoin(
      chatRoomMember,
      and(eq(chatRoomMember.roomId, chatRoom.id), eq(chatRoomMember.userId, actorId)),
    )
    .leftJoin(chatRoomConfiguration, eq(chatRoomConfiguration.roomId, chatRoom.id))
    .where(aliveInvitableRoom(roomId))
    .limit(1);
  return room ?? null;
}

async function refuseInvite(
  deps: RoomInviteDeps,
  {
    actorId,
    roomId,
    action,
    roomExists,
  }: { actorId: Uuid; roomId: Uuid; action: InviteAction; roomExists: boolean },
  meta: ClientMeta,
): Promise<never> {
  await emitAccessRefused(deps.accounts, deps.events, {
    actorId,
    resource: INVITE_AUDIT_RESOURCE,
    action,
    ...meta,
  });
  throw roomExists ? new ChatRoomInviteForbiddenError(roomId) : new ChatRoomNotFoundError(roomId);
}

export async function assertCanInvite(
  deps: RoomInviteDeps,
  { actorId, roomId, action }: { actorId: Uuid; roomId: Uuid; action: InviteAction },
  meta: ClientMeta,
) {
  const room = await invitingRoom(deps.drizzle.db, actorId, roomId);
  if (!room?.canInvite) {
    return refuseInvite(deps, { actorId, roomId, action, roomExists: room !== null }, meta);
  }
}

export async function isInviteeExcluded(
  deps: RoomInviteDeps,
  userId: Uuid,
  options?: AccountReadOptions,
) {
  return (
    isExcluded((await deps.accounts.getAccounts([userId], options)).get(userId)) ||
    (await isInviteePlayRefused(deps, userId))
  );
}

async function announceInvite(
  deps: RoomInviteDeps,
  {
    invite,
    withheld,
    roomName,
    inviterUsername,
    lapsed,
  }: {
    invite: Omit<typeof chatRoomInvite.$inferSelect, 'withheld'>;
    withheld: boolean;
    roomName: string;
    inviterUsername: string;
    lapsed: Awaited<ReturnType<typeof expirePendingInvites>>;
  },
  { ip, userAgent }: ClientMeta,
) {
  const { id: inviteId, roomId, inviterId: actorId, inviteeId: userId } = invite;
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(actorId);
  emitExpiredInvites(deps.events, lapsed, { actorId, actorPlayerId: playerId, ip, userAgent });
  const recorded = {
    inviteId,
    roomId,
    inviterId: actorId,
    inviteeId: userId,
    playerId,
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  };
  if (withheld) {
    deps.events.emit('chat.room.invite.withheld', recorded);
  } else {
    deps.events.emit('chat.room.invite.sent', {
      ...recorded,
      inviterUsername,
      roomName,
    });
  }
}

export async function inviteToRoom(
  deps: RoomInviteDeps,
  {
    actorId,
    roomId: rawRoomId,
    userId: rawUserId,
    ip,
    userAgent,
  }: { actorId: Uuid; roomId: Uuid; userId: Uuid } & ClientMeta,
) {
  const roomId = rawRoomId.toLowerCase();
  const userId = rawUserId.toLowerCase();
  if (actorId === userId) {
    throw new ChatRoomInviteSelfError();
  }
  const accounts = await deps.accounts.getAccounts([actorId, userId], { playEligibility: true });
  const target = accounts.get(userId);
  const playRefused = await isInviteePlayRefused(deps, userId);
  const banLocks = [chatLocks.platformBan(actorId), chatLocks.platformBan(userId)];
  const outcome = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatLocks.room(roomId), () =>
      withAdvisoryXactLocks(
        t,
        banLocks,
        async () => {
          const now = new Date();
          const room = await invitingRoom(t, actorId, roomId);
          if (!room?.canInvite) {
            return { refused: true, roomExists: room !== null } as const;
          }
          if (room.lockRoom) {
            throw new ChatRoomLockedError(roomId);
          }
          if (await hasActivePlatformBan(t, actorId, roomId, now)) {
            throw new ChatRoomBannedError(roomId);
          }
          if (!isInvitablePlayer(target)) {
            throw new ChatRoomInviteeNotPlayerError(userId);
          }
          const status = (await inviteStatuses(t, roomId, [userId], now)).get(userId);
          if (status === 'member') {
            throw new ChatRoomInviteeAlreadyMemberError(userId);
          }
          if (status === 'banned') {
            throw new ChatRoomInviteeBannedError(userId);
          }
          if (status === 'invited') {
            throw new ChatRoomInvitePendingError(userId);
          }
          const withheld =
            isExcluded(target) ||
            playRefused ||
            (await hasActivePlatformBan(t, userId, roomId, now)) ||
            (await hasActiveBlock(t, userId, actorId));
          const lapsed = await expirePendingInvites(
            t,
            and(eq(chatRoomInvite.roomId, roomId), eq(chatRoomInvite.inviteeId, userId)),
          );
          const [invite] = await t
            .insert(chatRoomInvite)
            .values({ roomId, inviterId: actorId, inviteeId: userId, withheld })
            .returning();
          if (!invite) {
            throw new Error('chat room invite insert returned no row');
          }
          return { refused: false, invite, roomName: room.name, lapsed } as const;
        },
        'shared',
      ),
    ),
  );
  if (outcome.refused) {
    return refuseInvite(
      deps,
      { actorId, roomId, action: 'create', roomExists: outcome.roomExists },
      { ip, userAgent },
    );
  }
  const { invite, roomName, lapsed } = outcome;
  const inviterUsername = accounts.get(actorId)?.username ?? UNKNOWN_PLAYER_USERNAME;
  const { withheld, ...sent } = invite;
  await announceInvite(
    deps,
    { invite: sent, withheld, roomName, inviterUsername, lapsed },
    { ip, userAgent },
  );
  return serializeRow(sent, { dateFields: ['createdAt', 'respondedAt'] });
}
