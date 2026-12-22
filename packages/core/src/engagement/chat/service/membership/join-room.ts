import { and, eq, isNull, or, gt } from 'drizzle-orm';
import type { Uuid, ClientMeta, Account } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import { isChatStaffRole } from '../../contract/constants.js';
import {
  chatRoom,
  chatRoomConfiguration,
  chatRoomMember,
  chatRoomBan,
} from '../../schema/index.js';
import { toRoom } from '../room/room.mappers.js';
import { chatLogger } from '../shared/chat-logger.js';
import type { MembershipDeps } from '../shared/deps.js';
import { chatLocks } from '../shared/chat-locks.js';
import {
  ChatRoomNotFoundError,
  ChatRoomLockedError,
  ChatRoomInviteOnlyError,
  ChatRoomBannedError,
  ChatRoomJoinCodeNotFoundError,
} from '../shared/shared.errors.js';
import { signalMemberJoined } from './signal-member-joined.js';

async function announceJoin(
  deps: MembershipDeps,
  { roomId, userId, isPublic }: { roomId: Uuid; userId: Uuid; isPublic: boolean },
  meta: ClientMeta & { adminId?: Uuid },
) {
  const accounts = await deps.accounts
    .getAccounts([userId])
    .catch((err: unknown): Map<string, Account> | null => {
      chatLogger.warn({ err, roomId, userId }, 'chat room joiner account read failed');
      return null;
    });
  const joiner = accounts?.get(userId);
  deps.events.emit('chat.room.member.joined', {
    roomId,
    userId,
    playerId: joiner?.player?.playerId ?? null,
    ...(meta.adminId ? { adminId: meta.adminId } : {}),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });
  const staff = isChatStaffRole(joiner?.role);
  if (!isPublic && accounts && !staff) {
    await signalMemberJoined(deps, roomId, userId);
  }
}

async function joinUnderRoomLock(
  deps: MembershipDeps,
  {
    roomId,
    userId,
    meta,
    predicate,
    inTransaction,
  }: {
    roomId: Uuid;
    userId: Uuid;
    meta: ClientMeta & { adminId?: Uuid };
    predicate: ReturnType<typeof and>;
    inTransaction?: (t: DrizzleTx) => Promise<void>;
  },
) {
  const { room, inserted } = await deps.drizzle.db.transaction((t) =>
    withAdvisoryXactLock(t, chatLocks.room(roomId), async () => {
      const [room] = await t.select().from(chatRoom).where(predicate).limit(1);
      if (!room) {
        throw new ChatRoomNotFoundError(roomId);
      }
      if (!meta.adminId) {
        const [config] = await t
          .select({
            lockRoom: chatRoomConfiguration.lockRoom,
            onlyInvitedCanJoin: chatRoomConfiguration.onlyInvitedCanJoin,
          })
          .from(chatRoomConfiguration)
          .where(eq(chatRoomConfiguration.roomId, roomId))
          .limit(1);
        const inviteOnly = !room.isPublic && config?.onlyInvitedCanJoin === true && !inTransaction;
        const [member] =
          config?.lockRoom || inviteOnly
            ? await t
                .select({ id: chatRoomMember.id })
                .from(chatRoomMember)
                .where(and(eq(chatRoomMember.roomId, roomId), eq(chatRoomMember.userId, userId)))
                .limit(1)
            : [];
        if (config?.lockRoom && !member) {
          throw new ChatRoomLockedError(roomId);
        }
        if (inviteOnly && !member) {
          throw new ChatRoomInviteOnlyError(roomId);
        }
      }
      const [ban] = await t
        .select({ id: chatRoomBan.id })
        .from(chatRoomBan)
        .where(
          and(
            eq(chatRoomBan.roomId, roomId),
            eq(chatRoomBan.userId, userId),
            isNull(chatRoomBan.liftedAt),
            or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, new Date())),
          ),
        )
        .limit(1);
      if (ban) {
        throw new ChatRoomBannedError(roomId);
      }
      await inTransaction?.(t);
      const inserted = await t
        .insert(chatRoomMember)
        .values({ roomId, userId })
        .onConflictDoNothing()
        .returning();
      return { room, inserted };
    }),
  );
  if (inserted.length > 0) {
    await announceJoin(deps, { roomId, userId, isPublic: room.isPublic }, meta);
  }
  return toRoom(room);
}

export function joinRoom(
  deps: MembershipDeps,
  { userId, joinCode, ip, userAgent }: { userId: Uuid; joinCode: string } & ClientMeta,
) {
  return deps.drizzle.db
    .select({ id: chatRoom.id })
    .from(chatRoom)
    .where(and(eq(chatRoom.joinCode, joinCode), isNull(chatRoom.deletedAt)))
    .limit(1)
    .then(([candidate]) => {
      if (!candidate) {
        throw new ChatRoomJoinCodeNotFoundError(joinCode);
      }
      return joinUnderRoomLock(deps, {
        roomId: candidate.id,
        userId,
        meta: { ip, userAgent },
        predicate: and(
          eq(chatRoom.id, candidate.id),
          eq(chatRoom.joinCode, joinCode),
          isNull(chatRoom.deletedAt),
        ),
      });
    });
}

export function joinByInvite(
  deps: MembershipDeps,
  {
    roomId,
    userId,
    ip,
    userAgent,
    inTransaction,
  }: {
    roomId: Uuid;
    userId: Uuid;
    inTransaction: (t: DrizzleTx) => Promise<void>;
  } & ClientMeta,
) {
  return joinUnderRoomLock(deps, {
    roomId,
    userId,
    meta: { ip, userAgent },
    predicate: and(
      eq(chatRoom.id, roomId),
      eq(chatRoom.isPublic, false),
      isNull(chatRoom.deletedAt),
      isNull(chatRoom.scheduledDeletionAt),
    ),
    inTransaction,
  });
}

export async function findMemberRoom(deps: MembershipDeps, roomId: Uuid, userId: Uuid) {
  const [row] = await deps.drizzle.db
    .select({ room: chatRoom })
    .from(chatRoom)
    .innerJoin(
      chatRoomMember,
      and(eq(chatRoomMember.roomId, chatRoom.id), eq(chatRoomMember.userId, userId)),
    )
    .where(and(eq(chatRoom.id, roomId), isNull(chatRoom.deletedAt)))
    .limit(1);
  return row ? toRoom(row.room) : null;
}

export function joinPublicRoom(
  deps: MembershipDeps,
  { roomId, userId, ip, userAgent }: { roomId: Uuid; userId: Uuid } & ClientMeta,
) {
  return joinUnderRoomLock(deps, {
    roomId,
    userId,
    meta: { ip, userAgent },
    predicate: and(
      eq(chatRoom.id, roomId),
      eq(chatRoom.isPublic, true),
      isNull(chatRoom.deletedAt),
    ),
  });
}

export function adminJoinRoom(
  deps: MembershipDeps,
  { roomId, userId, ip, userAgent }: { roomId: Uuid; userId: Uuid } & ClientMeta,
) {
  return joinUnderRoomLock(deps, {
    roomId,
    userId,
    meta: { ip, userAgent, adminId: userId },
    predicate: and(eq(chatRoom.id, roomId), isNull(chatRoom.deletedAt)),
  });
}
