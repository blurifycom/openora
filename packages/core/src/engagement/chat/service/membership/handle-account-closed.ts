import { eq, and, isNull, asc, isNotNull } from 'drizzle-orm';
import { type Uuid, chatChannel } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import { CHAT_ROOM_SCHEDULED_FOR_DELETION_SIGNAL } from '../../contract/constants.js';
import type { ChatRoomScheduledForDeletionSignal } from '../../contract/index.js';
import { chatRoom, chatRoomMember, chatRoomInvite } from '../../schema/index.js';
import { chatLogger } from '../shared/chat-logger.js';
import type { MembershipDeps } from '../shared/deps.js';
import { chatAccountLockKey } from '../shared/chat-room-lock-key.js';
import { revokeRoomChannelBestEffort } from '../stream/revoke-channel-best-effort.js';
import { closeAccountInRoom, type OwnershipHandover } from './close-account-in-room.js';
import { expirePendingInvites, emitExpiredInvites } from './expire-pending-invites.js';
import { reopenAccountInRoom } from './reopen-account-in-room.js';
import { signalRoleChange } from './signal-member-joined.js';

async function isAccountClosed(deps: MembershipDeps, userId: Uuid) {
  const account = (await deps.accounts.getAccounts([userId], { fresh: true })).get(userId);
  const player = account?.player;
  return !account || !account.isActive || (player?.accountClosed ?? player?.closed) === true;
}

async function settleAccountState(deps: MembershipDeps, userId: Uuid, wroteClosed: boolean) {
  if ((await isAccountClosed(deps, userId)) === wroteClosed) {
    return { success: true } as const;
  }
  return wroteClosed
    ? handleAccountReopened(deps, { userId })
    : handleAccountClosed(deps, { userId, closedAt: new Date() });
}

export async function handleAccountClosed(
  deps: MembershipDeps,
  {
    userId,
    closedAt,
  }: {
    userId: Uuid;
    closedAt: Date;
  },
): Promise<{ success: true }> {
  if (!(await isAccountClosed(deps, userId))) {
    return { success: true } as const;
  }
  const closed = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatAccountLockKey(userId), async () => {
      const rooms = await t
        .select({ id: chatRoom.id })
        .from(chatRoomMember)
        .innerJoin(chatRoom, eq(chatRoom.id, chatRoomMember.roomId))
        .where(
          and(
            eq(chatRoomMember.userId, userId),
            eq(chatRoom.isPublic, false),
            isNull(chatRoom.deletedAt),
          ),
        )
        .orderBy(asc(chatRoom.id));
      const received = await expirePendingInvites(t, eq(chatRoomInvite.inviteeId, userId));
      const results = [];
      for (const { id: roomId } of rooms) {
        results.push({
          roomId,
          result: await closeAccountInRoom(t, roomId, userId, closedAt),
        });
      }
      return { received, results };
    }),
  );
  const playerId =
    closed.results.length > 0 || closed.received.length > 0
      ? await deps.identityReader.getPlayerIdByUserIdSafe(userId)
      : null;
  emitExpiredInvites(deps.events, closed.received, { actorId: userId, actorPlayerId: playerId });
  for (const { roomId, result } of closed.results) {
    if (result) {
      emitExpiredInvites(deps.events, result.expired, {
        actorId: userId,
        actorPlayerId: playerId,
      });
      await announceAccountClosed(deps, roomId, userId, result.handover);
    }
  }
  return settleAccountState(deps, userId, true);
}

export async function handleAccountReopened(
  deps: MembershipDeps,
  { userId }: { userId: Uuid },
): Promise<{ success: true }> {
  if (await isAccountClosed(deps, userId)) {
    return { success: true } as const;
  }
  const restored = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatAccountLockKey(userId), async () => {
      const rooms = await t
        .select({ id: chatRoom.id })
        .from(chatRoomMember)
        .innerJoin(chatRoom, eq(chatRoom.id, chatRoomMember.roomId))
        .where(
          and(
            eq(chatRoomMember.userId, userId),
            isNotNull(chatRoomMember.accountClosedAt),
            eq(chatRoom.isPublic, false),
            isNull(chatRoom.deletedAt),
          ),
        )
        .orderBy(asc(chatRoom.id));
      const results = [];
      for (const { id: roomId } of rooms) {
        results.push({ roomId, restored: await reopenAccountInRoom(t, roomId, userId) });
      }
      return results;
    }),
  );
  for (const { roomId, restored: room } of restored) {
    if (room) {
      await announceDeletionCancelled(deps, roomId, userId, room);
    }
  }
  return settleAccountState(deps, userId, false);
}

async function announceDeletionCancelled(
  deps: MembershipDeps,
  roomId: Uuid,
  userId: Uuid,
  restored: { roomName: string; memberIds: Uuid[] },
) {
  deps.events.emit('chat.room.deletion.cancelled', {
    roomId,
    roomName: restored.roomName,
    ownerId: userId,
    memberIds: restored.memberIds,
  });
  await signalRoleChange(deps, roomId, userId, 'owner');
  const payload: ChatRoomScheduledForDeletionSignal = { roomId, scheduledDeletionAt: null };
  try {
    await deps.transport?.signal?.(
      chatChannel(roomId),
      CHAT_ROOM_SCHEDULED_FOR_DELETION_SIGNAL,
      payload,
    );
  } catch (err: unknown) {
    chatLogger.error({ err, roomId }, 'chat room deletion-cancelled signal failed');
  }
}

async function announceAccountClosed(
  deps: MembershipDeps,
  roomId: Uuid,
  userId: Uuid,
  handover: OwnershipHandover | null,
) {
  await revokeRoomChannelBestEffort(deps.drizzle.db, deps.transport, userId, roomId);
  if (!handover) {
    return;
  }
  if (handover.kind === 'transferred') {
    deps.events.emit('chat.room.ownership.transferred', {
      roomId,
      roomName: handover.roomName,
      previousOwnerId: userId,
      newOwnerId: handover.newOwnerId,
      reason: 'account-closed',
    });
    await signalRoleChange(deps, roomId, handover.newOwnerId, 'owner');
    await signalRoleChange(deps, roomId, userId, 'member');
    return;
  }
  deps.events.emit('chat.room.scheduled_for_deletion', {
    roomId,
    roomName: handover.roomName,
    previousOwnerId: userId,
    memberIds: handover.memberIds,
    scheduledDeletionAt: handover.scheduledDeletionAt.toISOString(),
  });
  await signalRoleChange(deps, roomId, userId, 'member');
  const payload: ChatRoomScheduledForDeletionSignal = {
    roomId,
    scheduledDeletionAt: handover.scheduledDeletionAt.toISOString(),
  };
  try {
    await deps.transport?.signal?.(
      chatChannel(roomId),
      CHAT_ROOM_SCHEDULED_FOR_DELETION_SIGNAL,
      payload,
    );
  } catch (err: unknown) {
    chatLogger.error({ err, roomId }, 'chat room scheduled-for-deletion signal failed');
  }
}
