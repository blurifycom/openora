import { eq, sql, count, and, isNotNull } from 'drizzle-orm';
import { type DrizzleTx, findOneOrThrow, pageToOffset } from '@openora/core/server';
import {
  providerSummaryColumns,
  playableGameCondition,
  categoryGameOrder,
  type CatalogActor,
  rankDirtyPatch,
} from '../../../shared/game-catalog.js';
import type { ReorderCategoryGamesInput, UpdateCategoryPinsInput } from '../../contract/index.js';
import { gameCategory, gameCategoryGame, game, gameProvider } from '../../schema/index.js';
import { enqueueGameCategoryRank } from './sweep-game-category-ranks.js';
import type { GameCategoryDeps } from '../shared/deps.js';
import { GameCategoryNotFoundError } from '../shared/shared.errors.js';
import { CategoryGameNotMemberError } from './category.errors.js';
import { requireSortDefinition } from './resolve-sort-patch.js';

export async function lockCategoryRow(tx: DrizzleTx, id: string) {
  return findOneOrThrow(
    await tx.select().from(gameCategory).where(eq(gameCategory.id, id)).limit(1).for('update'),
    new GameCategoryNotFoundError(id),
  );
}

export async function listCategoryGames(
  deps: GameCategoryDeps,
  id: string,
  { page, limit }: { page: number; limit: number },
) {
  findOneOrThrow(
    await deps.drizzle.db
      .select({ id: gameCategory.id })
      .from(gameCategory)
      .where(eq(gameCategory.id, id))
      .limit(1),
    new GameCategoryNotFoundError(id),
  );
  const where = eq(gameCategoryGame.categoryId, id);
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select({
        id: game.id,
        name: game.name,
        slug: game.slug,
        provider: providerSummaryColumns,
        thumbnailUrl: game.thumbnailUrl,
        customThumbnailUrl: game.customThumbnailUrl,
        isActive: game.isActive,
        isPlayable: sql<boolean>`${playableGameCondition()}`,
        position: gameCategoryGame.position,
        pinnedPosition: gameCategoryGame.pinnedPosition,
      })
      .from(gameCategoryGame)
      .innerJoin(game, eq(gameCategoryGame.gameId, game.id))
      .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
      .where(where)
      .orderBy(...categoryGameOrder())
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(gameCategoryGame).where(where),
  ]);
  return { items: rows, total: Number(n), page, limit };
}

export async function reorderCategoryGames(
  deps: GameCategoryDeps,
  { id, gameIds, actorId, ip, userAgent }: ReorderCategoryGamesInput & CatalogActor,
) {
  await deps.drizzle.db.transaction(async (tx) => {
    const category = await lockCategoryRow(tx, id);
    requireSortDefinition(deps.sorts, 'manual');

    const memberRows = await tx
      .select({ gameId: gameCategoryGame.gameId })
      .from(gameCategoryGame)
      .innerJoin(game, eq(gameCategoryGame.gameId, game.id))
      .where(eq(gameCategoryGame.categoryId, id))
      .orderBy(...categoryGameOrder());
    const memberIds = new Set(memberRows.map((row) => row.gameId));
    const missingId = gameIds.find((gameId) => !memberIds.has(gameId));
    if (missingId !== undefined) {
      throw new CategoryGameNotMemberError(missingId, id);
    }

    const sortKeyBefore = category.sortKey;
    const sortDirectionBefore = category.sortDirection;
    const sortParamsBefore = category.sortParams ?? {};
    const before = memberRows.map((row) => row.gameId);

    if (gameIds.length > 0) {
      await tx.execute(sql`
          UPDATE game_category_game AS gcg
          SET position = (v.pos - 1)::int
          FROM unnest(${sql.param(gameIds)}::uuid[]) WITH ORDINALITY AS v(game_id, pos)
          WHERE gcg.category_id = ${id} AND gcg.game_id = v.game_id
            AND gcg.position IS DISTINCT FROM (v.pos - 1)::int
        `);
    }
    const listedIds = new Set(gameIds);
    const unlistedIds = [...memberIds].filter((gameId) => !listedIds.has(gameId));
    if (unlistedIds.length > 0) {
      await tx.execute(sql`
          WITH unlisted AS (
            SELECT gcg.id, gcg.position AS current_position,
                   row_number() OVER (ORDER BY gcg.rank, g.name, g.id) AS rn
            FROM game_category_game gcg
            JOIN game g ON g.id = gcg.game_id
            WHERE gcg.category_id = ${id} AND gcg.game_id != ALL(${sql.param(gameIds)}::uuid[])
          )
          UPDATE game_category_game AS gcg
          SET position = (${gameIds.length} + unlisted.rn - 1)::int
          FROM unlisted
          WHERE gcg.id = unlisted.id
            AND unlisted.current_position IS DISTINCT FROM (${gameIds.length} + unlisted.rn - 1)::int
        `);
    }
    await tx
      .update(gameCategory)
      .set({
        sortKey: 'manual',
        sortDirection: null,
        sortParams: {},
        ...rankDirtyPatch(),
      })
      .where(eq(gameCategory.id, id));
    const after = [...gameIds, ...unlistedIds];
    await deps.events.emitInTransaction(tx, 'gaming.category.games_reordered', {
      categoryId: id,
      actorId,
      before,
      after,
      sortKeyBefore,
      sortKeyAfter: 'manual',
      sortDirectionBefore,
      sortDirectionAfter: null,
      sortParamsBefore,
      sortParamsAfter: {},
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
  });

  enqueueGameCategoryRank(deps.jobQueue, id);
  return {
    sortKey: 'manual' as const,
    sortDirection: null,
    sortParams: {},
  };
}

export async function updateCategoryPins(
  deps: GameCategoryDeps,
  { id, pins, actorId, ip, userAgent }: UpdateCategoryPinsInput & CatalogActor,
) {
  const outcome = await deps.drizzle.db.transaction(async (tx) => {
    await lockCategoryRow(tx, id);

    const memberRows = await tx
      .select({
        gameId: gameCategoryGame.gameId,
        pinnedPosition: gameCategoryGame.pinnedPosition,
      })
      .from(gameCategoryGame)
      .where(eq(gameCategoryGame.categoryId, id));
    const memberIds = new Set(memberRows.map((row) => row.gameId));
    const missingId = pins.find((pin) => !memberIds.has(pin.gameId))?.gameId;
    if (missingId !== undefined) {
      throw new CategoryGameNotMemberError(missingId, id);
    }

    const before = memberRows
      .filter(
        (row): row is { gameId: string; pinnedPosition: number } => row.pinnedPosition !== null,
      )
      .toSorted((a, b) => a.pinnedPosition - b.pinnedPosition)
      .map((row) => ({ gameId: row.gameId, position: row.pinnedPosition }));

    await tx
      .update(gameCategoryGame)
      .set({ pinnedPosition: null })
      .where(and(eq(gameCategoryGame.categoryId, id), isNotNull(gameCategoryGame.pinnedPosition)));

    if (pins.length > 0) {
      await tx.execute(sql`
          UPDATE game_category_game AS gcg
          SET pinned_position = v.position
          FROM (VALUES ${sql.join(
            pins.map((pin) => sql`(${pin.gameId}::uuid, ${pin.position}::int)`),
            sql`, `,
          )}) AS v(game_id, position)
          WHERE gcg.category_id = ${id} AND gcg.game_id = v.game_id
        `);
    }

    await tx.update(gameCategory).set(rankDirtyPatch()).where(eq(gameCategory.id, id));

    const after = pins.toSorted((a, b) => a.position - b.position);
    await deps.events.emitInTransaction(tx, 'gaming.category.pins_updated', {
      categoryId: id,
      actorId,
      before,
      after,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
    return { after };
  });

  enqueueGameCategoryRank(deps.jobQueue, id);
  return { pins: outcome.after };
}
