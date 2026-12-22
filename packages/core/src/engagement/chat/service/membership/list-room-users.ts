import { eq, and, asc, isNull, or, gt, desc } from 'drizzle-orm';
import { type Account, chatChannel } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { type DrizzleDb, type DrizzleTx, serializeRow } from '@openora/core/server';
import { isChatStaffRole, UNKNOWN_PLAYER_USERNAME } from '../../contract/constants.js';
import type { ChatRoom } from '../../contract/index.js';
import { chatRoom, chatRoomMember, chatRoomBan } from '../../schema/index.js';
import { verifyRoomAccess } from '../access/verify-room-access.js';
import { findRoomMember, assertRoomModerator } from '../moderation/assert-room-moderator.js';
import type { ChatDeps } from '../shared/deps.js';

export function visibleInRoster(
  member: { userId: User['id']; role: string },
  accounts: Map<string, Account>,
  { canSeeAdminUsers, creatorId }: { canSeeAdminUsers: boolean; creatorId: User['id'] | null },
) {
  return (
    canSeeAdminUsers ||
    !isChatStaffRole(accounts.get(member.userId)?.role) ||
    member.role === 'owner' ||
    member.userId === creatorId
  );
}

export async function getOnlineCount(deps: ChatDeps, roomId: ChatRoom['id'] | null) {
  const onlineUserIds = await deps.transport.getOnlineUserIds(chatChannel(roomId));
  const onlineUsers = await deps.accounts.getAccounts(onlineUserIds);
  const playerCount = [...onlineUsers.values()].filter(({ role }) => !isChatStaffRole(role)).length;
  return { count: playerCount };
}

async function viewerSeesAdminUsers(deps: ChatDeps, viewerId: User['id'] | undefined) {
  if (!viewerId) {
    return false;
  }
  const viewer = (await deps.accounts.getAccounts([viewerId], { fresh: true })).get(viewerId);
  return isChatStaffRole(viewer?.role);
}

function rosterUsername(accounts: Map<string, Account>, userId: User['id']) {
  return accounts.get(userId)?.username ?? UNKNOWN_PLAYER_USERNAME;
}

export async function roomRole(
  db: DrizzleDb | DrizzleTx,
  roomId: ChatRoom['id'],
  userId: User['id'],
) {
  return (await findRoomMember(db, roomId, userId))?.role ?? null;
}

export async function listRoomUsers(
  deps: ChatDeps,
  {
    roomId,
    actorId,
    status,
  }: {
    roomId: ChatRoom['id'];
    actorId: User['id'];
    status: 'all' | 'member' | 'owner';
  },
) {
  await assertRoomModerator(deps.drizzle.db, roomId, actorId);
  const role = status === 'all' ? undefined : status;
  const [room] = await deps.drizzle.db
    .select({ creatorId: chatRoom.creatorId })
    .from(chatRoom)
    .where(eq(chatRoom.id, roomId))
    .limit(1);
  const rows = await deps.drizzle.db
    .select()
    .from(chatRoomMember)
    .where(and(eq(chatRoomMember.roomId, roomId), role ? eq(chatRoomMember.role, role) : undefined))
    .orderBy(asc(chatRoomMember.joinedAt));
  const accounts = await deps.accounts.getAccounts(rows.map((m) => m.userId));
  const roster = {
    canSeeAdminUsers: await viewerSeesAdminUsers(deps, actorId),
    creatorId: room?.creatorId ?? null,
  };
  const members = rows.filter((member) => visibleInRoster(member, accounts, roster));
  const bans = await deps.drizzle.db
    .select()
    .from(chatRoomBan)
    .where(and(eq(chatRoomBan.roomId, roomId), isNull(chatRoomBan.liftedAt)));
  const now = Date.now();
  const activeBans = new Map(
    bans
      .filter((ban) => !ban.expiresAt || ban.expiresAt.getTime() > now)
      .map((ban) => [ban.userId, ban]),
  );
  return members.map((member) => {
    const ban = activeBans.get(member.userId);
    return serializeRow(
      {
        userId: member.userId,
        username: rosterUsername(accounts, member.userId),
        role: member.role,
        joinedAt: member.joinedAt,
        blocked: Boolean(ban),
        banId: ban?.id ?? null,
        banExpiresAt: ban?.expiresAt ?? null,
        isDeletedAccount: member.accountClosedAt !== null,
      },
      { dateFields: ['joinedAt', 'banExpiresAt'] },
    );
  });
}

export async function listRoomBlockedUsers(
  deps: ChatDeps,
  { roomId, actorId }: { roomId: ChatRoom['id']; actorId: User['id'] },
) {
  await assertRoomModerator(deps.drizzle.db, roomId, actorId);
  const rows = await deps.drizzle.db
    .select()
    .from(chatRoomBan)
    .where(
      and(
        eq(chatRoomBan.roomId, roomId),
        isNull(chatRoomBan.liftedAt),
        or(isNull(chatRoomBan.expiresAt), gt(chatRoomBan.expiresAt, new Date())),
      ),
    )
    .orderBy(desc(chatRoomBan.createdAt));
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (!latest.has(row.userId)) {
      latest.set(row.userId, row);
    }
  }
  return [...latest.values()].map((row) =>
    serializeRow(row, { dateFields: ['createdAt', 'expiresAt', 'liftedAt'] }),
  );
}

export async function listRoomMembers(
  deps: ChatDeps,
  { roomId, viewerId }: { roomId: ChatRoom['id']; viewerId?: User['id'] },
) {
  const room = await verifyRoomAccess(deps, roomId, viewerId);
  const rows = await deps.drizzle.db
    .select({
      userId: chatRoomMember.userId,
      role: chatRoomMember.role,
      joinedAt: chatRoomMember.joinedAt,
      accountClosedAt: chatRoomMember.accountClosedAt,
    })
    .from(chatRoomMember)
    .where(eq(chatRoomMember.roomId, roomId))
    .orderBy(asc(chatRoomMember.joinedAt));
  const accounts = await deps.accounts.getAccounts(rows.map((m) => m.userId));
  const roster = {
    canSeeAdminUsers: await viewerSeesAdminUsers(deps, viewerId),
    creatorId: room.creatorId,
  };
  const members = rows.filter((member) => visibleInRoster(member, accounts, roster));
  return members.map(({ accountClosedAt, ...m }) =>
    serializeRow(
      {
        ...m,
        username: rosterUsername(accounts, m.userId),
        isDeletedAccount: accountClosedAt !== null,
      },
      { dateFields: ['joinedAt'] },
    ),
  );
}
