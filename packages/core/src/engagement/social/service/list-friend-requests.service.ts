import { and, eq, isNull, or, inArray, SQL, sql, isNotNull } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { chatUserBlock } from '@openora/core/engagement/schema/chat';
import { serializeRow } from '@openora/core/server';
import type { FriendRequestDirection, FriendRequestEntry } from '../contract/index.js';
import { friendship } from '../schema/index.js';
import {
  type SocialDeps,
  pagedFriendships,
  playersWithUsername,
  socialLogger,
} from './friendships.service.js';

export async function listFriendRequests(
  deps: SocialDeps,
  callerId: Uuid,
  { direction, page, limit }: { direction: FriendRequestDirection; page: number; limit: number },
): Promise<{ items: FriendRequestEntry[]; total: number; page: number; limit: number }> {
  const directionColumn =
    direction === 'incoming' ? friendship.addresseeId : friendship.requesterId;
  const where = and(
    eq(directionColumn, callerId),
    isNull(friendship.acceptedAt),
    isNull(friendship.refusedAt),
    isNull(friendship.removedAt),
  );

  const { rows, total } = await pagedFriendships(deps, where, page, limit);

  const counterpartIds = rows.map((row) =>
    direction === 'incoming' ? row.requesterId : row.addresseeId,
  );

  const [players, mutualCounts, blocks] = await Promise.all([
    counterpartIds.length > 0 ? playersWithUsername(deps, counterpartIds) : Promise.resolve([]),
    direction === 'incoming' && counterpartIds.length > 0
      ? getMutualFriendsCounts(deps, callerId, counterpartIds)
      : Promise.resolve(new Map<string, number>()),
    counterpartIds.length > 0
      ? deps.drizzle.db
          .select({ blockerId: chatUserBlock.blockerId, blockedId: chatUserBlock.blockedId })
          .from(chatUserBlock)
          .where(
            and(
              isNull(chatUserBlock.removedAt),
              or(
                and(
                  eq(chatUserBlock.blockerId, callerId),
                  inArray(chatUserBlock.blockedId, counterpartIds),
                ),
                and(
                  inArray(chatUserBlock.blockerId, counterpartIds),
                  eq(chatUserBlock.blockedId, callerId),
                ),
              ),
            ),
          )
      : Promise.resolve([]),
  ]);
  const playerByUserId = new Map(players.map((p) => [p.userId, p]));
  const blockedCounterpartIds = new Set(
    blocks.map((b) => (b.blockerId === callerId ? b.blockedId : b.blockerId)),
  );

  const items = rows.flatMap((row) => {
    const counterpartId = direction === 'incoming' ? row.requesterId : row.addresseeId;
    const counterpartPlayer = playerByUserId.get(counterpartId);
    if (!counterpartPlayer) {
      socialLogger.error(
        { friendshipId: row.id, counterpartId },
        'listFriendRequests: no player+user pair for counterpart',
      );
      return [];
    }
    if (counterpartPlayer.closed) {
      return [];
    }
    if (blockedCounterpartIds.has(counterpartId)) {
      return [];
    }
    return [
      serializeRow(
        {
          friendshipId: row.id,
          userId: counterpartId,
          username: counterpartPlayer.username,
          avatarUrl: counterpartPlayer.avatarUrl,
          direction,
          createdAt: row.createdAt,
          mutualFriendsCount:
            direction === 'incoming' ? (mutualCounts.get(counterpartId) ?? 0) : null,
        },
        { dateFields: ['createdAt'] as const },
      ),
    ];
  });

  return { items, total, page, limit };
}

async function getMutualFriendsCounts(
  deps: SocialDeps,
  callerId: Uuid,
  requesterIds: readonly Uuid[],
): Promise<Map<string, number>> {
  const requesterInSet = inArray(friendship.requesterId, requesterIds);

  const callerFriends = deps.drizzle.db
    .select({
      friendId: new SQL.Aliased<string>(
        sql<string>`CASE WHEN ${eq(friendship.requesterId, callerId)} THEN ${friendship.addresseeId} ELSE ${friendship.requesterId} END`,
        'caller_friend_id',
      ),
    })
    .from(friendship)
    .where(
      and(
        or(eq(friendship.requesterId, callerId), eq(friendship.addresseeId, callerId)),
        isNotNull(friendship.acceptedAt),
        isNull(friendship.removedAt),
      ),
    )
    .as('caller_friends');

  const requesterFriends = deps.drizzle.db
    .select({
      otherId: new SQL.Aliased<string>(
        sql<string>`CASE WHEN ${requesterInSet} THEN ${friendship.requesterId} ELSE ${friendship.addresseeId} END`,
        'other_id',
      ),
      friendId: new SQL.Aliased<string>(
        sql<string>`CASE WHEN ${requesterInSet} THEN ${friendship.addresseeId} ELSE ${friendship.requesterId} END`,
        'requester_friend_id',
      ),
    })
    .from(friendship)
    .where(
      and(
        or(
          inArray(friendship.requesterId, requesterIds),
          inArray(friendship.addresseeId, requesterIds),
        ),
        isNotNull(friendship.acceptedAt),
        isNull(friendship.removedAt),
      ),
    )
    .as('requester_friends');

  const rows = await deps.drizzle.db
    .select({
      requesterId: requesterFriends.otherId,
      mutualCount: sql<string>`count(distinct ${callerFriends.friendId})`,
    })
    .from(requesterFriends)
    .innerJoin(callerFriends, eq(requesterFriends.friendId, callerFriends.friendId))
    .groupBy(requesterFriends.otherId);

  return new Map(rows.map((row) => [row.requesterId, Number(row.mutualCount)]));
}
