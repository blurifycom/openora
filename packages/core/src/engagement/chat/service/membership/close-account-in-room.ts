import { and, eq, isNull, sql, asc } from 'drizzle-orm';
import { type Uuid, DAY_MS } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import { OWNERLESS_ROOM_RETENTION_DAYS } from '../../contract/constants.js';
import { chatRoomMember, chatRoom, chatRoomInvite } from '../../schema/index.js';
import { chatLocks } from '../shared/chat-locks.js';
import { expireInvitesSentBy, expirePendingInvites } from './expire-pending-invites.js';

export const MODERATOR_ROLES = ['moderator', 'owner'] as const;

export type OwnershipHandover =
  | { kind: 'transferred'; roomName: string; newOwnerId: Uuid }
  | {
      kind: 'scheduled';
      roomName: string;
      scheduledDeletionAt: Date;
      memberIds: Uuid[];
    };

export function closeAccountInRoom(t: DrizzleTx, roomId: Uuid, userId: Uuid, closedAt: Date) {
  return withAdvisoryXactLock(t, chatLocks.room(roomId), async () => {
    const [stamped] = await t
      .update(chatRoomMember)
      .set({ accountClosedAt: closedAt })
      .where(
        and(
          eq(chatRoomMember.roomId, roomId),
          eq(chatRoomMember.userId, userId),
          isNull(chatRoomMember.accountClosedAt),
        ),
      )
      .returning({ role: chatRoomMember.role });
    if (!stamped) {
      const rederived = await rederiveHandover(t, roomId, userId, closedAt);
      return rederived && { ...rederived, expired: [] };
    }
    const expired = await expireInvitesSentBy(t, roomId, userId);
    if (stamped.role !== 'owner') {
      return { handover: null, expired };
    }
    const [room] = await t
      .select({ name: chatRoom.name })
      .from(chatRoom)
      .where(and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)))
      .limit(1);
    if (!room) {
      return { handover: null, expired };
    }
    const candidates = await t
      .select({ userId: chatRoomMember.userId })
      .from(chatRoomMember)
      .where(
        and(
          eq(chatRoomMember.roomId, roomId),
          eq(chatRoomMember.role, 'moderator'),
          isNull(chatRoomMember.accountClosedAt),
        ),
      )
      .orderBy(sql`${chatRoomMember.roleAssignedAt} asc nulls last`, asc(chatRoomMember.joinedAt));
    const demoteClosedOwner = () =>
      t
        .update(chatRoomMember)
        .set({ role: 'member', roleAssignedAt: null })
        .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)));

    const newOwnerId = await promoteFirstCandidate(t, { roomId, candidates, closedAt });

    if (newOwnerId) {
      await t.update(chatRoom).set({ creatorId: newOwnerId }).where(eq(chatRoom.id, roomId));
      await demoteClosedOwner();
      return {
        handover: {
          kind: 'transferred',
          roomName: room.name,
          newOwnerId,
        },
        expired,
      } as const;
    }

    const [scheduled] = await t
      .update(chatRoom)
      .set({
        creatorId: null,
        scheduledDeletionAt: new Date(closedAt.getTime() + OWNERLESS_ROOM_RETENTION_DAYS * DAY_MS),
      })
      .where(and(eq(chatRoom.id, roomId), isNull(chatRoom.scheduledDeletionAt)))
      .returning({ scheduledDeletionAt: chatRoom.scheduledDeletionAt });
    await demoteClosedOwner();
    if (!scheduled?.scheduledDeletionAt) {
      return { handover: null, expired };
    }
    const roomInvites = await expirePendingInvites(t, eq(chatRoomInvite.roomId, roomId));
    const recipients = await t
      .select({ userId: chatRoomMember.userId })
      .from(chatRoomMember)
      .where(and(eq(chatRoomMember.roomId, roomId), isNull(chatRoomMember.accountClosedAt)));
    return {
      handover: {
        kind: 'scheduled',
        roomName: room.name,
        scheduledDeletionAt: scheduled.scheduledDeletionAt,
        memberIds: recipients.map((m) => m.userId),
      },
      expired: [...expired, ...roomInvites],
    } as const;
  });
}

async function promoteFirstCandidate(
  t: DrizzleTx,
  {
    roomId,
    candidates: [candidate, ...rest],
    closedAt,
  }: { roomId: Uuid; candidates: readonly { userId: Uuid }[]; closedAt: Date },
): Promise<Uuid | null> {
  if (!candidate) {
    return null;
  }
  const promoted = await t
    .update(chatRoomMember)
    .set({ role: 'owner', roleAssignedAt: closedAt })
    .where(
      and(
        eq(chatRoomMember.roomId, roomId),
        eq(chatRoomMember.userId, candidate.userId),
        isNull(chatRoomMember.accountClosedAt),
      ),
    )
    .returning({ id: chatRoomMember.id });
  return promoted.length === 1
    ? candidate.userId
    : promoteFirstCandidate(t, { roomId, candidates: rest, closedAt });
}

async function rederiveHandover(t: DrizzleTx, roomId: Uuid, userId: Uuid, closedAt: Date) {
  const [member] = await t
    .select({ accountClosedAt: chatRoomMember.accountClosedAt })
    .from(chatRoomMember)
    .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
    .limit(1);
  if (member?.accountClosedAt?.getTime() !== closedAt.getTime()) {
    return null;
  }
  const [room] = await t
    .select({
      name: chatRoom.name,
      creatorId: chatRoom.creatorId,
      scheduledDeletionAt: chatRoom.scheduledDeletionAt,
    })
    .from(chatRoom)
    .where(and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, false), isNull(chatRoom.deletedAt)))
    .limit(1);
  if (!room) {
    return null;
  }
  if (room.creatorId) {
    const [successor] = await t
      .select({ userId: chatRoomMember.userId })
      .from(chatRoomMember)
      .where(
        and(
          eq(chatRoomMember.roomId, roomId),
          eq(chatRoomMember.userId, room.creatorId),
          eq(chatRoomMember.role, 'owner'),
          eq(chatRoomMember.roleAssignedAt, closedAt),
          isNull(chatRoomMember.accountClosedAt),
        ),
      )
      .limit(1);
    if (!successor) {
      return null;
    }
    return {
      handover: { kind: 'transferred', roomName: room.name, newOwnerId: successor.userId },
    } as const;
  }
  if (
    room.scheduledDeletionAt?.getTime() !==
    closedAt.getTime() + OWNERLESS_ROOM_RETENTION_DAYS * DAY_MS
  ) {
    return null;
  }
  const recipients = await t
    .select({ userId: chatRoomMember.userId })
    .from(chatRoomMember)
    .where(and(eq(chatRoomMember.roomId, roomId), isNull(chatRoomMember.accountClosedAt)));
  return {
    handover: {
      kind: 'scheduled',
      roomName: room.name,
      scheduledDeletionAt: room.scheduledDeletionAt,
      memberIds: recipients.map((m) => m.userId),
    },
  } as const;
}
