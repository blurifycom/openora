import { and, eq, type SQL } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import { chatRoomInvite } from '../../schema/index.js';
import { ChatRoomBannedError } from '../shared/shared.errors.js';
import { isInviteeExcluded } from './invite-to-room.js';
import { joinByInvite, findMemberRoom } from './join-room.js';
import {
  type InviteDb,
  deliverableInvite,
  hasActivePlatformBan,
  hasActiveBlock,
} from './live-invite.js';
import { ChatRoomInviteNotFoundError, ChatRoomInviterBlockedError } from './membership.errors.js';
import type { RoomInviteDeps } from './room-invite-deps.js';

export async function acceptRoomInvite(
  deps: RoomInviteDeps,
  { userId, inviteId, ip, userAgent }: { userId: Uuid; inviteId: Uuid } & ClientMeta,
) {
  const addressedToCaller = (db: InviteDb, now: Date) =>
    and(
      eq(chatRoomInvite.id, inviteId),
      eq(chatRoomInvite.inviteeId, userId),
      deliverableInvite(db, now),
    );
  const [invite] = await deps.drizzle.db
    .select({ roomId: chatRoomInvite.roomId, inviterId: chatRoomInvite.inviterId })
    .from(chatRoomInvite)
    .where(addressedToCaller(deps.drizzle.db, new Date()))
    .limit(1);
  if (!invite) {
    const room = await acceptedRoom(deps, userId, inviteId);
    if (!room) {
      throw new ChatRoomInviteNotFoundError(inviteId);
    }
    return room;
  }
  if (await isInviteeExcluded(deps, userId, { playEligibility: true })) {
    throw new ChatRoomInviteNotFoundError(inviteId);
  }
  const room = await joinWithInvite(deps, {
    userId,
    inviteId,
    invite,
    addressedToCaller,
    meta: { ip, userAgent },
  });
  if (!room.accepted) {
    return room.room;
  }
  deps.events.emit('chat.room.invite.accepted', {
    inviteId,
    roomId: invite.roomId,
    inviterId: invite.inviterId,
    inviteeId: userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  return room.room;
}

async function joinWithInvite(
  deps: RoomInviteDeps,
  {
    userId,
    inviteId,
    invite,
    addressedToCaller,
    meta,
  }: {
    userId: Uuid;
    inviteId: Uuid;
    invite: { roomId: Uuid; inviterId: Uuid };
    addressedToCaller: (db: InviteDb, now: Date) => SQL | undefined;
    meta: ClientMeta;
  },
) {
  try {
    const room = await joinByInvite(deps.membership, {
      roomId: invite.roomId,
      userId,
      ...meta,
      inTransaction: async (t) => {
        const now = new Date();
        const [locked] = await t
          .select({ id: chatRoomInvite.id })
          .from(chatRoomInvite)
          .where(addressedToCaller(t, now))
          .for('update', { of: chatRoomInvite })
          .limit(1);
        if (!locked) {
          throw new ChatRoomInviteNotFoundError(inviteId);
        }
        if (await hasActivePlatformBan(t, userId, invite.roomId, now)) {
          throw new ChatRoomBannedError(invite.roomId);
        }
        if (await hasActiveBlock(t, userId, invite.inviterId)) {
          throw new ChatRoomInviterBlockedError();
        }
        await t
          .update(chatRoomInvite)
          .set({ status: 'accepted', respondedAt: now })
          .where(eq(chatRoomInvite.id, inviteId));
      },
    });
    return { room, accepted: true } as const;
  } catch (err) {
    if (!(err instanceof ChatRoomInviteNotFoundError)) {
      throw err;
    }
    const room = await acceptedRoom(deps, userId, inviteId);
    if (!room) {
      throw err;
    }
    return { room, accepted: false } as const;
  }
}

async function acceptedRoom(deps: RoomInviteDeps, userId: Uuid, inviteId: Uuid) {
  const [accepted] = await deps.drizzle.db
    .select({ roomId: chatRoomInvite.roomId })
    .from(chatRoomInvite)
    .where(
      and(
        eq(chatRoomInvite.id, inviteId),
        eq(chatRoomInvite.inviteeId, userId),
        eq(chatRoomInvite.status, 'accepted'),
      ),
    )
    .limit(1);
  return accepted ? findMemberRoom(deps.membership, accepted.roomId, userId) : null;
}

export async function declineRoomInvite(
  deps: RoomInviteDeps,
  { userId, inviteId, ip, userAgent }: { userId: Uuid; inviteId: Uuid } & ClientMeta,
) {
  const db = deps.drizzle.db;
  const now = new Date();
  const [declined] = await db
    .update(chatRoomInvite)
    .set({ status: 'declined', respondedAt: now })
    .where(
      and(
        eq(chatRoomInvite.id, inviteId),
        eq(chatRoomInvite.inviteeId, userId),
        deliverableInvite(db, now),
      ),
    )
    .returning({ roomId: chatRoomInvite.roomId, inviterId: chatRoomInvite.inviterId });
  if (!declined) {
    throw new ChatRoomInviteNotFoundError(inviteId);
  }
  deps.events.emit('chat.room.invite.declined', {
    inviteId,
    roomId: declined.roomId,
    inviterId: declined.inviterId,
    inviteeId: userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  return { success: true } as const;
}
