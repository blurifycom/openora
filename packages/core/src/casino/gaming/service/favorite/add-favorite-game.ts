import { eq, and, desc, count, ne } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import {
  playableGameCondition,
  categoriesByGameIds,
  tagsByGameIds,
  toGame,
} from '../../../shared/game-catalog.js';
import { GAME_FAVORITE_LIMIT } from '../../contract/index.js';
import { game, gameProvider, gameFavorite, type Game } from '../../schema/index.js';
import type { GameFavoriteDeps } from '../shared/deps.js';
import { GameNotFoundError } from '../shared/shared.errors.js';
import { GameFavoriteLimitReachedError } from './favorite.errors.js';

function favoriteCapLockKey(userId: User['id']) {
  return `game-favorite-cap:${userId}`;
}

export async function listFavoriteGames(deps: GameFavoriteDeps, userId: User['id']) {
  const rows = await deps.drizzle.db
    .select({ game, provider: gameProvider })
    .from(gameFavorite)
    .innerJoin(game, eq(gameFavorite.gameId, game.id))
    .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
    .where(and(eq(gameFavorite.userId, userId), playableGameCondition()))
    .orderBy(desc(gameFavorite.createdAt), desc(gameFavorite.id));
  const gameIds = rows.map((r) => r.game.id);
  const [categories, tags] = await Promise.all([
    categoriesByGameIds(deps.drizzle.db, gameIds, true),
    tagsByGameIds(deps.drizzle.db, gameIds),
  ]);
  return rows.map((r) =>
    toGame({
      ...r,
      categories: categories.get(r.game.id) ?? [],
      tags: tags.get(r.game.id) ?? [],
    }),
  );
}

export async function listFavoriteGameIds(
  deps: GameFavoriteDeps,
  userId: User['id'],
): Promise<Game['id'][]> {
  const rows = await deps.drizzle.db
    .select({ gameId: gameFavorite.gameId })
    .from(gameFavorite)
    .where(eq(gameFavorite.userId, userId))
    .orderBy(desc(gameFavorite.createdAt), desc(gameFavorite.id));
  return rows.map((r) => r.gameId);
}

export async function addFavoriteGame(
  deps: GameFavoriteDeps,
  userId: User['id'],
  gameId: Game['id'],
) {
  const [playableGame] = await deps.drizzle.db
    .select({ id: game.id })
    .from(game)
    .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
    .where(and(eq(game.id, gameId), playableGameCondition()))
    .limit(1);
  if (!playableGame) {
    throw new GameNotFoundError(gameId);
  }

  await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, favoriteCapLockKey(userId), async () => {
      const [{ total }] = await tx
        .select({ total: count() })
        .from(gameFavorite)
        .where(and(eq(gameFavorite.userId, userId), ne(gameFavorite.gameId, gameId)));
      if (Number(total) >= GAME_FAVORITE_LIMIT) {
        throw new GameFavoriteLimitReachedError(GAME_FAVORITE_LIMIT);
      }
      await tx.insert(gameFavorite).values({ userId, gameId }).onConflictDoNothing();
    }),
  );
  return { success: true } as const;
}

export async function removeFavoriteGame(
  deps: GameFavoriteDeps,
  userId: User['id'],
  gameId: Game['id'],
) {
  await deps.drizzle.db
    .delete(gameFavorite)
    .where(and(eq(gameFavorite.userId, userId), eq(gameFavorite.gameId, gameId)));
  return { success: true } as const;
}
