import { asc, count, eq, and, inArray } from 'drizzle-orm';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { cached, findOneOrThrow } from '@openora/core/server';
import {
  playableGameCondition,
  categoriesByGameIds,
  tagsByGameIds,
} from '../../../shared/game-catalog.js';
import { lobbyCategory, lobbyCategoryGame } from '../../schema/index.js';
import { type LobbyDeps, LOBBY_CACHE_TTL_MS } from '../shared/deps.js';
import { toGameSummary } from '../shared/shared.mappers.js';
import { LobbyCategoryNotFoundError } from './category.errors.js';

const CATEGORIES_CACHE_KEY = 'lobby:categories';

export async function listCategories(deps: LobbyDeps) {
  return cached(deps.cache, CATEGORIES_CACHE_KEY, LOBBY_CACHE_TTL_MS, async () => {
    const db = deps.drizzle.db;
    const [categories, counts] = await Promise.all([
      db.select().from(lobbyCategory).orderBy(asc(lobbyCategory.sortOrder)),
      db
        .select({ categoryId: lobbyCategoryGame.categoryId, n: count() })
        .from(lobbyCategoryGame)
        .innerJoin(game, eq(lobbyCategoryGame.gameId, game.id))
        .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
        .where(playableGameCondition())
        .groupBy(lobbyCategoryGame.categoryId),
    ]);

    const countMap = new Map(counts.map((row) => [row.categoryId, Number(row.n)]));

    return categories.map((category) => ({
      id: category.id,
      name: category.name,
      slug: category.slug,
      sortOrder: category.sortOrder,
      gameCount: countMap.get(category.id) ?? 0,
    }));
  });
}

export async function getCategoryGames(deps: LobbyDeps, slug: string) {
  const db = deps.drizzle.replica;
  const category = findOneOrThrow(
    await db.select().from(lobbyCategory).where(eq(lobbyCategory.slug, slug)),
    new LobbyCategoryNotFoundError(slug),
  );
  const links = await db
    .select()
    .from(lobbyCategoryGame)
    .where(eq(lobbyCategoryGame.categoryId, category.id))
    .orderBy(asc(lobbyCategoryGame.sortOrder));

  const gameIds = links.map((l) => l.gameId);

  const rows =
    gameIds.length > 0
      ? await db
          .select({ game, provider: gameProvider })
          .from(game)
          .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
          .where(and(inArray(game.id, gameIds), playableGameCondition()))
      : [];

  const playableIds = rows.map((r) => r.game.id);
  const [categories, tags] = await Promise.all([
    categoriesByGameIds(db, playableIds, true),
    tagsByGameIds(db, playableIds),
  ]);

  const gameMap = new Map(rows.map((r) => [r.game.id, r]));

  return {
    id: category.id,
    name: category.name,
    slug: category.slug,
    games: gameIds
      .map((id) => gameMap.get(id))
      .filter(
        (
          g,
        ): g is {
          game: typeof game.$inferSelect;
          provider: typeof gameProvider.$inferSelect;
        } => g !== undefined,
      )
      .map((r) =>
        toGameSummary({
          ...r,
          categories: categories.get(r.game.id) ?? [],
          tags: tags.get(r.game.id) ?? [],
        }),
      ),
  };
}
