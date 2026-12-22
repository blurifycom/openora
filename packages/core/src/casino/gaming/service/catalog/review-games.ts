import { type DrizzleTx } from '@openora/core/server';
import { inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  type CatalogActor,
  pendingReviewCondition,
  markCategoriesRankDirtyForGames,
} from '../../../shared/game-catalog.js';
import type { ReviewGamesInput, ReviewGameInput } from '../../contract/index.js';
import { game } from '../../schema/index.js';
import type { GameBulkDeps } from '../shared/deps.js';
import { GameNotFoundError } from '../shared/shared.errors.js';
import { GameNotPendingReviewError } from './catalog.errors.js';
import {
  sortIds,
  dedupe,
  targetCondition,
  assertWithinGameBulkCap,
  resolveGameScope,
  approveGames,
  unplayableAmong,
} from './resolve-game-scope.js';

async function approvePending(tx: DrizzleTx, pendingIds: string[]) {
  const changedGameIds = await approveGames(tx, pendingIds);
  const dirtiedCategoryIds = await markCategoriesRankDirtyForGames(tx, changedGameIds);
  const unplayableGameIds =
    changedGameIds.length > 0 ? await unplayableAmong(tx, inArray(game.id, changedGameIds)) : [];
  return { changedGameIds, dirtiedCategoryIds, unplayableGameIds };
}

async function declinePending(tx: DrizzleTx, pendingIds: string[]) {
  const rows =
    pendingIds.length > 0
      ? await tx
          .update(game)
          .set({ reviewStatus: 'declined', reviewedAt: new Date() })
          .where(inArray(game.id, pendingIds))
          .returning({ id: game.id })
      : [];
  return {
    changedGameIds: rows.map((row) => row.id),
    dirtiedCategoryIds: [] as string[],
    unplayableGameIds: [] as string[],
  };
}

export async function reviewGames(
  deps: GameBulkDeps,
  { decision, actorId, ip, userAgent, ...target }: ReviewGamesInput & CatalogActor,
) {
  const gameIds = sortIds(dedupe(target.gameIds));
  const providerIds = sortIds(dedupe(target.providerIds));
  const pending = pendingReviewCondition();
  const condition = targetCondition(gameIds, providerIds, pending);
  const bulkOperationId = randomUUID();

  const outcome = await deps.drizzle.db.transaction(async (tx) => {
    await assertWithinGameBulkCap(tx, condition);
    const { games, notFoundGameIds, notFoundProviderIds } = await resolveGameScope(tx, {
      gameIds,
      providerIds,
      gameLockMode: 'update',
      providerGameFilter: pending,
    });
    const pendingIds = games.filter((row) => row.reviewStatus === 'pending').map((row) => row.id);
    const { changedGameIds, dirtiedCategoryIds, unplayableGameIds } =
      decision === 'approve'
        ? await approvePending(tx, pendingIds)
        : await declinePending(tx, pendingIds);
    const notFound = { gameIds: notFoundGameIds, providerIds: notFoundProviderIds };
    if (changedGameIds.length > 0) {
      if (decision === 'approve') {
        await deps.events.emitInTransaction(tx, 'gaming.games.bulk_updated', {
          operation: 'set_active',
          actorId,
          bulkOperationId,
          target: { gameIds, providerIds },
          isActive: true,
          changedGameIds: sortIds(changedGameIds),
          changedProviderIds: [],
          affectedCategoryIds: sortIds(dirtiedCategoryIds),
          notFound,
          ip: ip ?? null,
          userAgent: userAgent ?? null,
        });
      }
      await deps.events.emitInTransaction(tx, 'gaming.games.reviewed', {
        actorId,
        decision,
        previousStatus: 'pending',
        gameIds: sortIds(changedGameIds),
        bulkOperationId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }
    return {
      notFound,
      changedGameIds: sortIds(changedGameIds),
      unchangedCount: games.length - changedGameIds.length,
      unplayableGameIds,
    };
  });

  const { notFound } = outcome;

  return {
    games: {
      updatedCount: outcome.changedGameIds.length,
      unchangedCount: outcome.unchangedCount,
    },
    notFound,
    unplayableGameIds: outcome.unplayableGameIds,
  };
}

export async function reviewGame(
  deps: GameBulkDeps,
  { id, ...input }: ReviewGameInput & CatalogActor,
) {
  const result = await reviewGames(deps, { ...input, gameIds: [id] });
  if (result.notFound.gameIds.length > 0) {
    throw new GameNotFoundError(id);
  }
  if (result.games.updatedCount === 0) {
    throw new GameNotPendingReviewError();
  }
}
