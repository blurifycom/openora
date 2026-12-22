import { sql, and, eq } from 'drizzle-orm';
import { createLogger } from '@openora/core/server';
import { rankDirtyPatch, isRankDirty, isGamePlayable } from '../../../shared/game-catalog.js';
import {
  type GameCategory,
  gameCategory,
  gameCategoryGame,
  game,
  gameProvider,
} from '../../schema/index.js';
import type { GameSortRankingDeps } from '../shared/deps.js';
import { requireSortDefinition } from './resolve-sort-patch.js';

const logger = createLogger('gaming');

export function mergePinnedOrder(
  order: readonly string[],
  pins: ReadonlyMap<string, number>,
): string[] {
  const rest = order.filter((id) => !pins.has(id));
  const pinned = order
    .filter((id) => pins.has(id))
    .toSorted((a, b) => (pins.get(a) ?? 0) - (pins.get(b) ?? 0));
  return pinned.reduce(
    (result, id) => result.toSpliced(Math.min(pins.get(id) ?? 0, result.length), 0, id),
    rest,
  );
}

type RankClaim = Pick<GameCategory, 'rankSeq' | 'sortKey' | 'sortDirection' | 'sortParams'>;

const MAX_RANK_ATTEMPTS = 3;

export async function rankGameCategory(
  deps: GameSortRankingDeps,
  categoryId: GameCategory['id'],
): Promise<void> {
  for (const _attempt of Array.from({ length: MAX_RANK_ATTEMPTS })) {
    const claim = await claimCategoryRank(deps, categoryId);
    if (!claim) {
      return;
    }
    const orderedIds = await computeCategoryRank(deps, categoryId, claim).catch((err: unknown) => {
      logger.warn(
        { err, categoryId, sortKey: claim.sortKey },
        'gaming.category.rank: sort failed, retaining previous ranks',
      );
      return null;
    });
    const outcome = await finalizeCategoryRank(deps, categoryId, claim, orderedIds);
    if (outcome !== 'stale') {
      return;
    }
  }
}

async function claimCategoryRank(deps: GameSortRankingDeps, categoryId: GameCategory['id']) {
  const [claim] = await deps.drizzle.db
    .update(gameCategory)
    .set({ ...rankDirtyPatch(), updatedAt: sql`${gameCategory.updatedAt}` })
    .where(and(eq(gameCategory.id, categoryId), isRankDirty()))
    .returning({
      rankSeq: gameCategory.rankSeq,
      sortKey: gameCategory.sortKey,
      sortDirection: gameCategory.sortDirection,
      sortParams: gameCategory.sortParams,
    });
  return claim;
}

function isGameIdList(ranked: unknown): ranked is readonly string[] {
  return Array.isArray(ranked);
}

async function computeCategoryRank(
  deps: GameSortRankingDeps,
  categoryId: GameCategory['id'],
  claim: RankClaim,
) {
  const definition = requireSortDefinition(deps.sorts, claim.sortKey);
  const params = definition.paramsSchema.parse(claim.sortParams ?? {});
  const direction = claim.sortDirection ?? definition.directions[0];
  if (!definition.directions.includes(direction)) {
    throw new Error('Configured sort direction is no longer supported');
  }
  const memberRows = await deps.drizzle.db
    .select({
      gameId: gameCategoryGame.gameId,
      pinnedPosition: gameCategoryGame.pinnedPosition,
      isActive: game.isActive,
      isUnavailable: game.isUnavailable,
      providerIsActive: gameProvider.isActive,
    })
    .from(gameCategoryGame)
    .innerJoin(game, eq(gameCategoryGame.gameId, game.id))
    .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
    .where(eq(gameCategoryGame.categoryId, categoryId));
  const gameIds = memberRows.map((row) => row.gameId);

  const ranked: unknown = await definition.rank({ categoryId, gameIds, direction, params });
  if (!isGameIdList(ranked)) {
    throw new Error('A custom sort must return the list of game ids');
  }

  const memberIdSet = new Set(gameIds);
  const definedOrder = [...new Set(ranked)].filter((id) => memberIdSet.has(id));
  const seen = new Set<string>(definedOrder);
  const omittedOrder = gameIds.filter((id) => !seen.has(id));
  const fullOrder = [...definedOrder, ...omittedOrder];

  const playableIds = new Set(
    memberRows
      .filter((row) =>
        isGamePlayable(
          { isActive: row.isActive, isUnavailable: row.isUnavailable },
          { isActive: row.providerIsActive },
        ),
      )
      .map((row) => row.gameId),
  );
  const playableOrder = fullOrder.filter((id) => playableIds.has(id));
  const unplayableOrder = fullOrder.filter((id) => !playableIds.has(id));
  const pins = new Map(
    memberRows.flatMap((row) =>
      row.pinnedPosition !== null && playableIds.has(row.gameId)
        ? [[row.gameId, row.pinnedPosition] as const]
        : [],
    ),
  );
  return [...mergePinnedOrder(playableOrder, pins), ...unplayableOrder];
}

async function finalizeCategoryRank(
  deps: GameSortRankingDeps,
  categoryId: GameCategory['id'],
  claim: RankClaim,
  orderedIds: string[] | null,
) {
  return deps.drizzle.db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ rankSeq: gameCategory.rankSeq })
      .from(gameCategory)
      .where(eq(gameCategory.id, categoryId))
      .limit(1)
      .for('update');
    if (!locked) {
      return 'missing';
    }
    if (locked.rankSeq !== claim.rankSeq) {
      return 'stale';
    }
    if (orderedIds === null) {
      await tx
        .update(gameCategory)
        .set({
          rankFailures: sql`${gameCategory.rankFailures} + 1`,
          updatedAt: sql`${gameCategory.updatedAt}`,
        })
        .where(eq(gameCategory.id, categoryId));
      return 'failed';
    }
    if (orderedIds.length > 0) {
      await tx.execute(sql`
          UPDATE game_category_game AS gcg
          SET rank = (v.rnk - 1)::int
          FROM unnest(${sql.param(orderedIds)}::uuid[]) WITH ORDINALITY AS v(game_id, rnk)
          WHERE gcg.category_id = ${categoryId} AND gcg.game_id = v.game_id
            AND gcg.rank IS DISTINCT FROM (v.rnk - 1)::int
        `);
    }
    await tx
      .update(gameCategory)
      .set({
        rankedAt: sql`${gameCategory.rankDirtyAt}`,
        rankFailures: 0,
        updatedAt: sql`${gameCategory.updatedAt}`,
      })
      .where(eq(gameCategory.id, categoryId));
    return 'success';
  });
}
