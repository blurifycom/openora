import type { User } from '@openora/core/contracts';
import { pageToOffset } from '@openora/core/server';
import type { PlayerSearchResult, PlayerProfileCard } from '../contract/index.js';
import type { PlayerDeps } from './list-players.service.js';
import { PlayerNotFoundError } from './player-management.errors.js';

export async function searchPlayers(
  deps: PlayerDeps,
  {
    q,
    page,
    limit,
    viewerId,
  }: {
    q: string;
    page: number;
    limit: number;
    viewerId: User['id'];
  },
): Promise<PlayerSearchResult[]> {
  const excluded = await deps.blockReader.getExcludedUserIds(viewerId);
  const ids = await deps.userDirectory.findPlayerIds(q, limit, {
    excludeUserIds: [viewerId, ...excluded],
    playerOnly: true,
    usernameOnly: true,
    offset: pageToOffset(page, limit),
  });
  if (ids.length === 0) {
    return [];
  }
  const summaries = new Map(
    (await deps.userDirectory.lookupPlayers(ids)).map((s) => [s.userId, s]),
  );
  return ids.flatMap((id) => {
    const s = summaries.get(id);
    return s
      ? [{ userId: s.userId, username: s.username, avatarUrl: s.avatarUrl, level: s.level }]
      : [];
  });
}

export async function getPlayerProfile(
  deps: PlayerDeps,
  userId: User['id'],
  viewerId: User['id'],
): Promise<PlayerProfileCard> {
  const summaries = await deps.userDirectory.lookupPlayers([userId]);
  const summary = summaries.find((s) => s.userId === userId);
  if (!summary) {
    throw new PlayerNotFoundError(userId);
  }
  const isSelf = userId === viewerId;
  const stats = isSelf ? await deps.gameReporting.getPlayerStats(userId) : null;
  return {
    userId: summary.userId,
    username: summary.username,
    avatarUrl: summary.avatarUrl,
    level: summary.level,
    joinedAt: isSelf ? summary.createdAt.toISOString() : null,
    totalWagered: stats?.totalWagered ?? null,
    totalBets: stats?.totalBets ?? null,
    currency: isSelf ? summary.currency : null,
  };
}
