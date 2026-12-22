import { and, eq, isNull, notExists, desc } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import type { ChatRoomInviteCandidate, ChatRoomInviteLookup } from '../../contract/index.js';
import { chatRoomInvite, chatRoom, chatRoomMember } from '../../schema/index.js';
import { assertCanInvite, isInviteeExcluded } from './invite-to-room.js';
import { inviteStatuses, isInvitablePlayer, deliverableInvite } from './live-invite.js';
import type { RoomInviteDeps } from './room-invite-deps.js';

const MY_INVITES_LIMIT = 100;

export async function searchRoomInviteCandidates(
  deps: RoomInviteDeps,
  {
    actorId,
    roomId,
    q,
    limit,
    ip,
    userAgent,
  }: {
    actorId: Uuid;
    roomId: Uuid;
    q: string;
    limit: number;
  } & ClientMeta,
): Promise<ChatRoomInviteCandidate[]> {
  await assertCanInvite(deps, { actorId, roomId, action: 'search' }, { ip, userAgent });
  const found = await deps.accounts.searchPlayers({ query: q, excludeUserId: actorId, limit });
  const statuses = await inviteStatuses(
    deps.drizzle.db,
    roomId,
    found.map((account) => account.userId),
    new Date(),
  );
  return found.map((account) => ({
    userId: account.userId,
    username: account.username,
    avatarUrl: account.avatarUrl,
    inviteStatus: statuses.get(account.userId) ?? 'available',
  }));
}

export async function getRoomInviteStatuses(
  deps: RoomInviteDeps,
  {
    actorId,
    roomId,
    userIds,
    ip,
    userAgent,
  }: {
    actorId: Uuid;
    roomId: Uuid;
    userIds: Uuid[];
  } & ClientMeta,
): Promise<ChatRoomInviteLookup[]> {
  await assertCanInvite(deps, { actorId, roomId, action: 'lookup' }, { ip, userAgent });
  const ids = [...new Set(userIds.map((id) => id.toLowerCase()))];
  const accounts = await deps.accounts.getAccounts(ids);
  const statuses = await inviteStatuses(
    deps.drizzle.db,
    roomId,
    ids.filter((id) => isInvitablePlayer(accounts.get(id))),
    new Date(),
  );
  return ids.map((id) => ({ userId: id, inviteStatus: statuses.get(id) ?? 'unavailable' }));
}

export async function listMyRoomInvites(deps: RoomInviteDeps, userId: Uuid) {
  if (await isInviteeExcluded(deps, userId, { playEligibility: true })) {
    return [];
  }
  const db = deps.drizzle.db;
  const rows = await db
    .select({
      id: chatRoomInvite.id,
      roomId: chatRoomInvite.roomId,
      roomName: chatRoom.name,
      inviterId: chatRoomInvite.inviterId,
      createdAt: chatRoomInvite.createdAt,
    })
    .from(chatRoomInvite)
    .innerJoin(
      chatRoom,
      and(
        eq(chatRoom.id, chatRoomInvite.roomId),
        eq(chatRoom.isPublic, false),
        isNull(chatRoom.deletedAt),
        isNull(chatRoom.scheduledDeletionAt),
      ),
    )
    .where(
      and(
        eq(chatRoomInvite.inviteeId, userId),
        deliverableInvite(db, new Date()),
        notExists(
          db
            .select({ id: chatRoomMember.id })
            .from(chatRoomMember)
            .where(
              and(
                eq(chatRoomMember.roomId, chatRoomInvite.roomId),
                eq(chatRoomMember.userId, userId),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(chatRoomInvite.createdAt))
    .limit(MY_INVITES_LIMIT);
  const inviters = await deps.accounts.getAccounts(rows.map((row) => row.inviterId));
  return rows.map((row) =>
    serializeRow(
      { ...row, inviterUsername: inviters.get(row.inviterId)?.username ?? null },
      { dateFields: ['createdAt'] },
    ),
  );
}
