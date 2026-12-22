import { or, eq, and, gt, exists, isNull, notExists, inArray } from 'drizzle-orm';
import { DAY_MS, type Uuid, type Account } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { ROOM_INVITE_EXPIRY_DAYS } from '../../contract/constants.js';
import type { ChatRoomInviteCandidateStatus } from '../../contract/index.js';
import { platformScopesFor } from '../../moderation/index.js';
import {
  chatRoomMember,
  chatRoomConfiguration,
  chatRoomInvite,
  chatRoom,
  chatPlatformBan,
  chatRoomBan,
  chatUserBlock,
} from '../../schema/index.js';

export const INVITE_AUDIT_RESOURCE = 'chat.room_invite';

export type InviteAction = 'create' | 'search' | 'lookup';

export type InviteDb = DrizzleDb | DrizzleTx;

export const invitingRole = or(
  eq(chatRoomMember.role, 'owner'),
  and(eq(chatRoomMember.role, 'moderator'), eq(chatRoomConfiguration.moderatorInvite, true)),
);

export function liveInvite(db: InviteDb, now: Date) {
  return and(
    eq(chatRoomInvite.status, 'pending'),
    gt(chatRoomInvite.createdAt, new Date(now.getTime() - ROOM_INVITE_EXPIRY_DAYS * DAY_MS)),
    exists(
      db
        .select({ id: chatRoom.id })
        .from(chatRoom)
        .where(aliveInvitableRoom(chatRoomInvite.roomId)),
    ),
    exists(
      db
        .select({ id: chatRoomMember.id })
        .from(chatRoomMember)
        .leftJoin(chatRoomConfiguration, eq(chatRoomConfiguration.roomId, chatRoomMember.roomId))
        .where(
          and(
            eq(chatRoomMember.roomId, chatRoomInvite.roomId),
            eq(chatRoomMember.userId, chatRoomInvite.inviterId),
            isNull(chatRoomMember.accountClosedAt),
            invitingRole,
          ),
        ),
    ),
    notExists(
      db
        .select({ id: chatPlatformBan.id })
        .from(chatPlatformBan)
        .where(
          and(
            eq(chatPlatformBan.userId, chatRoomInvite.inviterId),
            activePlatformBan(chatRoomInvite.roomId, now),
          ),
        ),
    ),
  );
}

export function deliverableInvite(db: InviteDb, now: Date) {
  return and(liveInvite(db, now), eq(chatRoomInvite.withheld, false));
}

function activeRoomBan(roomId: Uuid, now: Date) {
  return and(
    eq(chatRoomBan.roomId, roomId),
    isNull(chatRoomBan.liftedAt),
    or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, now)),
  );
}

function activePlatformBan(roomId: Uuid | typeof chatRoomInvite.roomId, now: Date) {
  return and(
    isNull(chatPlatformBan.liftedAt),
    or(isNull(chatPlatformBan.expiresAt), gt(chatPlatformBan.expiresAt, now)),
    or(
      inArray(chatPlatformBan.scope, platformScopesFor('private')),
      and(eq(chatPlatformBan.scope, 'room'), eq(chatPlatformBan.roomId, roomId)),
    ),
    or(isNull(chatPlatformBan.roomId), eq(chatPlatformBan.roomId, roomId)),
  );
}

function activeBlock(blockerId: Uuid, blockedId: Uuid) {
  return and(
    eq(chatUserBlock.blockerId, blockerId),
    eq(chatUserBlock.blockedId, blockedId),
    isNull(chatUserBlock.removedAt),
  );
}

export async function hasActivePlatformBan(db: InviteDb, userId: Uuid, roomId: Uuid, now: Date) {
  const [ban] = await db
    .select({ id: chatPlatformBan.id })
    .from(chatPlatformBan)
    .where(and(eq(chatPlatformBan.userId, userId), activePlatformBan(roomId, now)))
    .limit(1);
  return ban !== undefined;
}

export async function hasActiveBlock(db: InviteDb, blockerId: Uuid, blockedId: Uuid) {
  const [block] = await db
    .select({ blockerId: chatUserBlock.blockerId })
    .from(chatUserBlock)
    .where(activeBlock(blockerId, blockedId))
    .limit(1);
  return block !== undefined;
}

export function aliveInvitableRoom(roomId: Uuid | typeof chatRoomInvite.roomId) {
  return and(
    eq(chatRoom.id, roomId),
    eq(chatRoom.isPublic, false),
    isNull(chatRoom.deletedAt),
    isNull(chatRoom.scheduledDeletionAt),
  );
}

export async function inviteStatuses(
  db: InviteDb,
  roomId: Uuid,
  userIds: readonly Uuid[],
  now: Date,
): Promise<Map<Uuid, ChatRoomInviteCandidateStatus>> {
  if (userIds.length === 0) {
    return new Map();
  }
  const ids = [...userIds];
  const members = await db
    .select({ userId: chatRoomMember.userId })
    .from(chatRoomMember)
    .where(and(eq(chatRoomMember.roomId, roomId), inArray(chatRoomMember.userId, ids)));
  const bans = await db
    .select({ userId: chatRoomBan.userId })
    .from(chatRoomBan)
    .where(and(activeRoomBan(roomId, now), inArray(chatRoomBan.userId, ids)));
  const invites = await db
    .select({ userId: chatRoomInvite.inviteeId })
    .from(chatRoomInvite)
    .where(
      and(
        eq(chatRoomInvite.roomId, roomId),
        inArray(chatRoomInvite.inviteeId, ids),
        liveInvite(db, now),
      ),
    );
  const memberIds = new Set(members.map((row) => row.userId));
  const bannedIds = new Set(bans.map((row) => row.userId));
  const invitedIds = new Set(invites.map((row) => row.userId));
  return new Map(
    ids.map((id) => [
      id,
      memberIds.has(id)
        ? 'member'
        : bannedIds.has(id)
          ? 'banned'
          : invitedIds.has(id)
            ? 'invited'
            : 'available',
    ]),
  );
}

export const isInvitablePlayer = (account: Account | undefined): account is Account =>
  account?.role === 'player' && account.player !== null;
