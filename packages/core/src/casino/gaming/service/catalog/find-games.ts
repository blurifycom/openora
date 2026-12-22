import { and, ilike, eq, inArray, exists, sql, asc, count } from 'drizzle-orm';
import { likeContains } from '@openora/core/server';
import {
  type GamesFind,
  type GamesFindInput,
  GAMES_FIND_MAX_CATEGORIES,
} from '../../contract/index.js';
import { game, gameProvider, gameCategoryGame, gameCategory } from '../../schema/index.js';
import type { GamesFindDeps } from '../shared/deps.js';

type GameCategoryRef = GamesFind['games'][number]['categories'][number];

export async function findGames(
  deps: GamesFindDeps,
  { search, providerSlug, gameType, reviewStatus, active, gameCategoryId, limit }: GamesFindInput,
): Promise<GamesFind> {
  const db = deps.drizzle.db;
  const where = and(
    search ? ilike(game.name, likeContains(search)) : undefined,
    providerSlug ? eq(gameProvider.slug, providerSlug) : undefined,
    gameType ? eq(game.gameType, gameType) : undefined,
    reviewStatus?.length ? inArray(game.reviewStatus, reviewStatus) : undefined,
    active === undefined ? undefined : eq(game.isActive, active),
    gameCategoryId
      ? exists(
          db
            .select({ one: sql`1` })
            .from(gameCategoryGame)
            .where(
              and(
                eq(gameCategoryGame.gameId, game.id),
                eq(gameCategoryGame.categoryId, gameCategoryId),
              ),
            ),
        )
      : undefined,
  );
  const [rows, totals] = await Promise.all([
    db
      .select({
        gameId: game.id,
        name: game.name,
        slug: game.slug,
        provider: gameProvider.name,
        gameType: game.gameType,
        reviewStatus: game.reviewStatus,
        isActive: game.isActive,
        isUnavailable: game.isUnavailable,
      })
      .from(game)
      .innerJoin(gameProvider, eq(gameProvider.id, game.providerId))
      .where(where)
      .orderBy(asc(game.name), asc(game.id))
      .limit(limit + 1),
    db
      .select({ total: count() })
      .from(game)
      .innerJoin(gameProvider, eq(gameProvider.id, game.providerId))
      .where(where),
  ]);
  const page = rows.slice(0, limit);
  const categoriesOf = await findCategoriesByGame(
    deps,
    page.map((row) => row.gameId),
  );
  return {
    total: totals[0]?.total ?? 0,
    truncated: rows.length > limit,
    games: page.map((row) => ({ ...row, categories: categoriesOf.get(row.gameId) ?? [] })),
  };
}

async function findCategoriesByGame(
  deps: GamesFindDeps,
  gameIds: readonly string[],
): Promise<Map<string, GameCategoryRef[]>> {
  if (gameIds.length === 0) {
    return new Map();
  }
  const rows = await deps.drizzle.db
    .select({
      gameId: gameCategoryGame.gameId,
      gameCategoryId: gameCategory.id,
      name: gameCategory.name,
    })
    .from(gameCategoryGame)
    .innerJoin(gameCategory, eq(gameCategory.id, gameCategoryGame.categoryId))
    .where(inArray(gameCategoryGame.gameId, [...gameIds]))
    .orderBy(asc(gameCategory.sortOrder), asc(gameCategory.name), asc(gameCategory.id));
  const byGame = new Map<string, GameCategoryRef[]>();
  for (const { gameId, ...category } of rows) {
    const held = byGame.get(gameId) ?? [];
    if (held.length < GAMES_FIND_MAX_CATEGORIES) {
      byGame.set(gameId, [...held, category]);
    }
  }
  return byGame;
}
