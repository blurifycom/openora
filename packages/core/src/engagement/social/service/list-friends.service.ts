import { and, or, eq, inArray, isNull, isNotNull } from 'drizzle-orm';
import { MINUTE_MS, type Uuid } from '@openora/core/contracts';
import { chatUserBlock, chatUserIgnore } from '@openora/core/engagement/schema/chat';
import { serializeRow } from '@openora/core/server';
import type { Relationship, FriendListEntry } from '../contract/index.js';
import { friendship } from '../schema/index.js';
import {
  type SocialDeps,
  playersWithUsername,
  type FriendshipRow,
  pagedFriendships,
  socialLogger,
} from './friendships.service.js';

const ONLINE_STATUS_WINDOW_MS = 3 * MINUTE_MS;

export async function getRelationships(
  deps: SocialDeps,
  callerId: Uuid,
  targetUserIds: readonly Uuid[],
): Promise<Relationship[]> {
  const uniqueTargetIds = [...new Set(targetUserIds)];

  const players = await playersWithUsername(deps, uniqueTargetIds);
  const playerByUserId = new Map(players.map((p) => [p.userId, p]));

  const friendships = await deps.drizzle.db
    .select()
    .from(friendship)
    .where(
      and(
        or(
          and(
            eq(friendship.requesterId, callerId),
            inArray(friendship.addresseeId, uniqueTargetIds),
          ),
          and(
            inArray(friendship.requesterId, uniqueTargetIds),
            eq(friendship.addresseeId, callerId),
          ),
        ),
        isNull(friendship.removedAt),
      ),
    );
  const friendshipByTargetId = new Map<string, FriendshipRow>();
  for (const row of friendships) {
    const targetId = row.requesterId === callerId ? row.addresseeId : row.requesterId;
    friendshipByTargetId.set(targetId, row);
  }

  const blocks = await deps.drizzle.db
    .select({ blockerId: chatUserBlock.blockerId, blockedId: chatUserBlock.blockedId })
    .from(chatUserBlock)
    .where(
      and(
        isNull(chatUserBlock.removedAt),
        or(
          and(
            eq(chatUserBlock.blockerId, callerId),
            inArray(chatUserBlock.blockedId, uniqueTargetIds),
          ),
          and(
            inArray(chatUserBlock.blockerId, uniqueTargetIds),
            eq(chatUserBlock.blockedId, callerId),
          ),
        ),
      ),
    );
  const blockedByMe = new Set(
    blocks.filter((b) => b.blockerId === callerId).map((b) => b.blockedId),
  );
  const blockedByTarget = new Set(
    blocks.filter((b) => b.blockedId === callerId).map((b) => b.blockerId),
  );

  return targetUserIds.map((userId): Relationship => {
    const targetPlayer = playerByUserId.get(userId);
    if (!targetPlayer || targetPlayer.closed || blockedByTarget.has(userId)) {
      return { userId, status: 'unavailable', friendshipId: null, canSendRequest: false };
    }
    if (blockedByMe.has(userId)) {
      return { userId, status: 'blocked_by_me', friendshipId: null, canSendRequest: false };
    }

    const existing = friendshipByTargetId.get(userId);
    if (!existing) {
      return {
        userId,
        status: 'none',
        friendshipId: null,
        canSendRequest: targetPlayer.allowFriendRequests,
      };
    }
    if (existing.refusedAt !== null) {
      return { userId, status: 'refused', friendshipId: existing.id, canSendRequest: false };
    }
    if (existing.acceptedAt !== null) {
      return { userId, status: 'friends', friendshipId: existing.id, canSendRequest: false };
    }
    const status = existing.requesterId === callerId ? 'pending_outgoing' : 'pending_incoming';
    return { userId, status, friendshipId: existing.id, canSendRequest: false };
  });
}

export async function listFriends(
  deps: SocialDeps,
  callerId: Uuid,
  { page, limit }: { page: number; limit: number },
): Promise<{ items: FriendListEntry[]; total: number; page: number; limit: number }> {
  const where = and(
    or(eq(friendship.requesterId, callerId), eq(friendship.addresseeId, callerId)),
    isNotNull(friendship.acceptedAt),
    isNull(friendship.removedAt),
  );

  const { rows, total } = await pagedFriendships(deps, where, page, limit);

  const otherUserIds = rows.map((row) =>
    row.requesterId === callerId ? row.addresseeId : row.requesterId,
  );
  const [players, ignores] =
    otherUserIds.length > 0
      ? await Promise.all([
          playersWithUsername(deps, otherUserIds),
          deps.drizzle.db
            .select({ ignoredId: chatUserIgnore.ignoredId })
            .from(chatUserIgnore)
            .where(
              and(
                eq(chatUserIgnore.ignorerId, callerId),
                isNull(chatUserIgnore.removedAt),
                inArray(chatUserIgnore.ignoredId, otherUserIds),
              ),
            ),
        ])
      : [[], []];
  const playerByUserId = new Map(players.map((p) => [p.userId, p]));
  const ignoredIds = new Set(ignores.map((i) => i.ignoredId));

  const now = Date.now();

  const items = rows.flatMap((row) => {
    const userId = row.requesterId === callerId ? row.addresseeId : row.requesterId;
    const targetPlayer = playerByUserId.get(userId);
    if (!targetPlayer) {
      socialLogger.error(
        { friendshipId: row.id, userId },
        'listFriends: no player+user pair for friend',
      );
      return [];
    }
    if (targetPlayer.closed) {
      return [];
    }
    const lastSeenAt = targetPlayer.showOnlineStatusToFriends ? targetPlayer.lastSeenAt : null;
    const isOnline = lastSeenAt !== null && now - lastSeenAt.getTime() <= ONLINE_STATUS_WINDOW_MS;
    const status = targetPlayer.showOnlineStatusToFriends
      ? isOnline
        ? ('online' as const)
        : ('offline' as const)
      : null;
    return [
      serializeRow(
        {
          userId,
          friendshipId: row.id,
          username: targetPlayer.username,
          status,
          lastSeenAt,
          isIgnored: ignoredIds.has(userId),
        },
        { dateFields: ['lastSeenAt'] as const },
      ),
    ];
  });

  return { items, total, page, limit };
}
