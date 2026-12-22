import { type SQL, and, or, ilike, eq, exists, asc, count } from 'drizzle-orm';
import { likeContains, pageToOffset } from '@openora/core/server';
import {
  toGame,
  playableGameCondition,
  categoryGameOrder,
  categoriesByGameIds,
  tagsByGameIds,
} from '../../../shared/game-catalog.js';
import type { ListGamesInput } from '../../contract/index.js';
import { game, gameProvider, gameCategoryGame, gameCategory } from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';

export async function listGamesPublic(deps: GamingDeps, input: ListGamesInput) {
  return listGames(deps, {
    ...input,
    playableOnly: true,
    sort: 'public',
    includeInvisibleTags: false,
    toItem: toGame,
  });
}

function gameListWhere(
  db: GamingDeps['drizzle']['db'],
  {
    q,
    providerId,
    categoryId,
    isActive,
    isUnavailable,
    playableOnly,
    usePublicCategoryJoin,
    filters,
  }: Pick<ListGamesInput, 'q' | 'providerId' | 'categoryId'> & {
    isActive?: boolean;
    isUnavailable?: boolean;
    playableOnly: boolean;
    usePublicCategoryJoin: boolean;
    filters: (SQL | undefined)[];
  },
) {
  return and(
    ...filters,
    q
      ? or(
          ilike(game.name, likeContains(q)),
          ilike(game.slug, likeContains(q)),
          ilike(gameProvider.name, likeContains(q)),
        )
      : undefined,
    providerId ? eq(game.providerId, providerId) : undefined,
    playableOnly
      ? playableGameCondition()
      : isActive === undefined
        ? undefined
        : eq(game.isActive, isActive),
    isUnavailable !== undefined ? eq(game.isUnavailable, isUnavailable) : undefined,
    categoryId !== undefined && !usePublicCategoryJoin
      ? exists(
          db
            .select({ gameId: gameCategoryGame.gameId })
            .from(gameCategoryGame)
            .innerJoin(gameCategory, eq(gameCategoryGame.categoryId, gameCategory.id))
            .where(
              and(
                eq(gameCategoryGame.gameId, game.id),
                eq(gameCategoryGame.categoryId, categoryId),
                playableOnly ? eq(gameCategory.isActive, true) : undefined,
              ),
            ),
        )
      : undefined,
    categoryId !== undefined && usePublicCategoryJoin
      ? eq(gameCategoryGame.categoryId, categoryId)
      : undefined,
    usePublicCategoryJoin ? eq(gameCategory.isActive, true) : undefined,
  );
}

function selectGamePage(
  db: GamingDeps['drizzle']['db'],
  {
    where,
    orderBy,
    usePublicCategoryJoin,
    page,
    limit,
  }: {
    where: SQL | undefined;
    orderBy: (SQL | SQL.Aliased)[] | ReturnType<typeof categoryGameOrder>;
    usePublicCategoryJoin: boolean;
    page: number;
    limit: number;
  },
) {
  const gamesQuery = db
    .select({ game, provider: gameProvider })
    .from(game)
    .innerJoin(gameProvider, eq(game.providerId, gameProvider.id));
  const countQuery = db
    .select({ n: count() })
    .from(game)
    .innerJoin(gameProvider, eq(game.providerId, gameProvider.id));
  return usePublicCategoryJoin
    ? Promise.all([
        gamesQuery
          .innerJoin(gameCategoryGame, eq(gameCategoryGame.gameId, game.id))
          .innerJoin(gameCategory, eq(gameCategoryGame.categoryId, gameCategory.id))
          .where(where)
          .orderBy(...orderBy)
          .limit(limit)
          .offset(pageToOffset(page, limit)),
        countQuery
          .innerJoin(gameCategoryGame, eq(gameCategoryGame.gameId, game.id))
          .innerJoin(gameCategory, eq(gameCategoryGame.categoryId, gameCategory.id))
          .where(where),
      ])
    : Promise.all([
        gamesQuery
          .where(where)
          .orderBy(...orderBy)
          .limit(limit)
          .offset(pageToOffset(page, limit)),
        countQuery.where(where),
      ]);
}

export async function listGames<Item>(
  deps: GamingDeps,
  {
    page,
    limit,
    q,
    providerId,
    categoryId,
    isActive,
    isUnavailable,
    playableOnly,
    sort,
    includeInvisibleTags,
    toItem,
    filters = [],
  }: ListGamesInput & {
    isActive?: boolean;
    isUnavailable?: boolean;
    playableOnly: boolean;
    sort: 'admin' | 'public';
    includeInvisibleTags: boolean;
    toItem: (row: Parameters<typeof toGame>[0]) => Item;
    filters?: (SQL | undefined)[];
  },
) {
  const db = playableOnly ? deps.drizzle.replica : deps.drizzle.db;
  const usePublicCategoryJoin = sort === 'public' && categoryId !== undefined;
  const where = gameListWhere(db, {
    q,
    providerId,
    categoryId,
    isActive,
    isUnavailable,
    playableOnly,
    usePublicCategoryJoin,
    filters,
  });
  const orderBy = usePublicCategoryJoin
    ? categoryGameOrder()
    : sort === 'admin'
      ? [asc(gameProvider.name), asc(gameProvider.slug), asc(game.name), asc(game.id)]
      : [asc(game.name)];
  const [rows, [{ n }]] = await selectGamePage(db, {
    where,
    orderBy,
    usePublicCategoryJoin,
    page,
    limit,
  });
  const [categories, tags] = await Promise.all([
    categoriesByGameIds(
      db,
      rows.map((r) => r.game.id),
      playableOnly,
    ),
    tagsByGameIds(
      db,
      rows.map((r) => r.game.id),
      {
        includeInvisible: includeInvisibleTags,
      },
    ),
  ]);
  return {
    items: rows.map((r) =>
      toItem({
        ...r,
        categories: categories.get(r.game.id) ?? [],
        tags: tags.get(r.game.id) ?? [],
      }),
    ),
    total: Number(n),
    page,
    limit,
  };
}
