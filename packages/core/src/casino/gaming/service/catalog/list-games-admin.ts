import {
  type SQL,
  sql,
  inArray,
  notExists,
  exists,
  not,
  and,
  eq,
  type SQLWrapper,
  count,
} from 'drizzle-orm';
import type { PgTable, PgColumn } from 'drizzle-orm/pg-core';
import type { GameGeoCheckPort, GameGeoRules } from '@openora/core/contracts';
import {
  toAdminGame,
  countWhere,
  playableGameCondition,
  pendingReviewCondition,
} from '../../../shared/game-catalog.js';
import type { ListAdminGamesInput } from '../../contract/index.js';
import {
  game,
  gameCategoryGame,
  gameTagGame,
  gameProvider,
  gameCategory,
} from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';
import { GameGeoFiltersUnavailableError } from './catalog.errors.js';
import { listGames } from './list-games.js';

function ruledBy(gameIds: readonly string[], providerIds: readonly string[]): SQL {
  return sql`(${game.id} = ANY(${sql.param([...new Set(gameIds)])}::uuid[]) or ${game.providerId} = ANY(${sql.param([...new Set(providerIds)])}::uuid[]))`;
}

export function withInactive<T extends { total: number; active: number }>(counts: T) {
  return { ...counts, inactive: counts.total - counts.active };
}

function geoRuleFilters(
  geo: Awaited<ReturnType<typeof loadGeoRules>> | undefined,
  {
    geoBlocked,
    geoBlockedCountries,
  }: Pick<ListAdminGamesInput, 'geoBlocked' | 'geoBlockedCountries'>,
) {
  return [
    geoBlocked === undefined || !geo
      ? undefined
      : geoBlocked
        ? ruledBy(
            geo.games.map((r) => r.gameId),
            geo.providers.map((r) => r.providerId),
          )
        : not(
            ruledBy(
              geo.games.map((r) => r.gameId),
              geo.providers.map((r) => r.providerId),
            ),
          ),
    geoBlockedCountries && geo
      ? and(
          ...geoBlockedCountries.map((countryCode) =>
            ruledBy(
              geo.games.filter((r) => r.countryCode === countryCode).map((r) => r.gameId),
              geo.providers.filter((r) => r.countryCode === countryCode).map((r) => r.providerId),
            ),
          ),
        )
      : undefined,
  ];
}

export async function listGamesAdmin(
  deps: GamingDeps,
  {
    categoryIds,
    uncategorized,
    tagIds,
    gameTypes,
    reviewStatuses,
    geoBlocked,
    geoBlockedCountries,
    geoAvailableCountries,
    matchingGameIds,
    ...input
  }: ListAdminGamesInput & { matchingGameIds?: readonly string[] },
) {
  const wantsGeo = geoBlocked !== undefined || geoBlockedCountries || geoAvailableCountries;
  const gameGeoCheck = deps.gameGeoCheck;
  if (wantsGeo && !gameGeoCheck?.listGeoRulePairs) {
    throw new GameGeoFiltersUnavailableError();
  }
  const db = deps.drizzle.db;
  const geo =
    wantsGeo && gameGeoCheck
      ? await loadGeoRules(gameGeoCheck, geoBlocked, [
          ...(geoBlockedCountries ?? []),
          ...(geoAvailableCountries ?? []),
        ])
      : undefined;
  const geoAvailableFilter =
    geoAvailableCountries && gameGeoCheck && geo
      ? await buildGeoAvailableFilter(geoAvailableCountries, gameGeoCheck, geo)
      : undefined;
  const anyCategory = rowsWhere(deps, {
    table: gameCategoryGame,
    column: gameCategoryGame.gameId,
    equals: game.id,
  });
  return listGames(deps, {
    ...input,
    playableOnly: false,
    sort: 'admin',
    includeInvisibleTags: true,
    toItem: toAdminGame,
    filters: [
      categoryIds
        ? linkedToAll({
            values: categoryIds,
            pairs: db
              .select({ gameId: gameCategoryGame.gameId, value: gameCategoryGame.categoryId })
              .from(gameCategoryGame)
              .where(inArray(gameCategoryGame.categoryId, categoryIds)),
          })
        : undefined,
      uncategorized === undefined
        ? undefined
        : uncategorized
          ? notExists(anyCategory)
          : exists(anyCategory),
      tagIds
        ? linkedToAll({
            values: tagIds,
            pairs: db
              .select({ gameId: gameTagGame.gameId, value: gameTagGame.tagId })
              .from(gameTagGame)
              .where(inArray(gameTagGame.tagId, tagIds)),
          })
        : undefined,
      gameTypes ? inArray(game.gameType, gameTypes) : undefined,
      reviewStatuses ? inArray(game.reviewStatus, reviewStatuses) : undefined,
      ...geoRuleFilters(geo, { geoBlocked, geoBlockedCountries }),
      geoAvailableFilter,
      matchingGameIds
        ? sql`${game.id} = ANY(${sql.param([...matchingGameIds])}::uuid[])`
        : undefined,
    ],
  });
}

async function loadGeoRules(
  gameGeoCheck: GameGeoCheckPort,
  geoBlocked: boolean | undefined,
  countries: string[],
): Promise<GameGeoRules> {
  const listGeoRulePairs = gameGeoCheck.listGeoRulePairs;
  if (!listGeoRulePairs) {
    throw new GameGeoFiltersUnavailableError();
  }
  return listGeoRulePairs.call(
    gameGeoCheck,
    geoBlocked === undefined ? { countries: [...new Set(countries)] } : undefined,
  );
}

async function buildGeoAvailableFilter(
  countries: string[],
  gameGeoCheck: GameGeoCheckPort,
  geo: GameGeoRules,
): Promise<SQL | undefined> {
  const globallyBlocked = new Set(await gameGeoCheck.listGloballyBlockedCountries());
  if (countries.some((countryCode) => globallyBlocked.has(countryCode))) {
    return sql`false`;
  }
  const wanted = new Set(countries);
  return not(
    ruledBy(
      geo.games.filter((r) => wanted.has(r.countryCode)).map((r) => r.gameId),
      geo.providers.filter((r) => wanted.has(r.countryCode)).map((r) => r.providerId),
    ),
  );
}

function rowsWhere(
  deps: GamingDeps,
  {
    table,
    column,
    equals,
  }: {
    table: PgTable;
    column: PgColumn;
    equals: PgColumn;
  },
) {
  return deps.drizzle.db
    .select({ one: sql`1` })
    .from(table)
    .where(eq(column, equals));
}

function linkedToAll({ pairs, values }: { pairs: SQLWrapper; values: string[] }) {
  return inArray(
    game.id,
    sql`(select pairs.game_id from (${pairs}) as pairs(game_id, value) group by pairs.game_id having count(distinct pairs.value) = ${values.length})`,
  );
}

export async function getCatalogStats(deps: GamingDeps) {
  const db = deps.drizzle.db;
  const [[providers], [categories], [games]] = await Promise.all([
    db
      .select({
        total: count(),
        active: countWhere(eq(gameProvider.isActive, true)),
        autoApprove: countWhere(eq(gameProvider.autoApproveNewGames, true)),
      })
      .from(gameProvider),
    db
      .select({ total: count(), active: countWhere(eq(gameCategory.isActive, true)) })
      .from(gameCategory),
    db
      .select({
        total: count(),
        active: countWhere(eq(game.isActive, true)),
        unavailable: countWhere(eq(game.isUnavailable, true)),
        playable: countWhere(playableGameCondition()),
        pendingReview: countWhere(pendingReviewCondition()),
      })
      .from(game)
      .innerJoin(gameProvider, eq(game.providerId, gameProvider.id)),
  ]);
  return {
    providers: withInactive(providers),
    categories: withInactive(categories),
    games: withInactive(games),
  };
}
