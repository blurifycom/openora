import { and, inArray, ne, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { GameProviderAggregatorMapping, GameReviewStatus } from '@openora/core/contracts';
import {
  type CatalogActor,
  mappingsByProviderIds,
  isUnreviewed,
  markCategoriesRankDirtyForGames,
  markCategoriesRankDirtyForProviders,
} from '../../../shared/game-catalog.js';
import type { SetGamesActiveInput } from '../../contract/index.js';
import { gameProvider, game } from '../../schema/index.js';
import { providerSnapshot } from '../shared/shared.mappers.js';
import type { GameBulkDeps } from '../shared/deps.js';
import {
  sortIds,
  dedupe,
  targetCondition,
  assertWithinGameBulkCap,
  resolveGameScope,
  approveGames,
  unplayableAmong,
} from './resolve-game-scope.js';

export async function setGamesActive(
  deps: GameBulkDeps,
  { isActive, actorId, ip, userAgent, ...target }: SetGamesActiveInput & CatalogActor,
) {
  const gameIds = sortIds(dedupe(target.gameIds));
  const providerIds = sortIds(dedupe(target.providerIds));
  const condition = targetCondition(gameIds, providerIds);
  const bulkOperationId = randomUUID();

  const outcome = await deps.drizzle.db.transaction(async (tx) => {
    await assertWithinGameBulkCap(tx, condition);
    const { games, providerRows, notFoundGameIds, notFoundProviderIds } = await resolveGameScope(
      tx,
      { gameIds, providerIds, gameLockMode: 'update' },
    );
    const existingProviderIds = providerRows.map((row) => row.id);

    const mappingsByProvider =
      existingProviderIds.length > 0
        ? await mappingsByProviderIds(tx, existingProviderIds)
        : new Map<string, GameProviderAggregatorMapping[]>();

    let changedProviderIds: string[] = [];
    if (existingProviderIds.length > 0) {
      const rows = await tx
        .update(gameProvider)
        .set({ isActive })
        .where(
          and(inArray(gameProvider.id, existingProviderIds), ne(gameProvider.isActive, isActive)),
        )
        .returning({ id: gameProvider.id });
      changedProviderIds = rows.map((row) => row.id);
    }
    const changedProviderIdSet = new Set(changedProviderIds);
    const changedProviderSnapshots = providerRows
      .filter((row) => changedProviderIdSet.has(row.id))
      .map((row) => {
        const mappings = mappingsByProvider.get(row.id) ?? [];
        return {
          providerId: row.id,
          before: providerSnapshot(row, mappings),
          after: providerSnapshot({ ...row, isActive }, mappings),
        };
      });

    const namedGameIds = new Set(gameIds);
    const toFlip = games.filter((row) => row.isActive !== isActive);
    const unreviewed = isActive ? toFlip.filter((row) => isUnreviewed(row.reviewStatus)) : [];
    const toApprove = unreviewed.filter((row) => namedGameIds.has(row.id));
    const reviewSkipped = unreviewed.filter((row) => !namedGameIds.has(row.id));
    const reviewSkippedIds = new Set(reviewSkipped.map((row) => row.id));
    const approvedIds = new Set(toApprove.map((row) => row.id));
    const toPlainFlip = toFlip
      .filter((row) => !reviewSkippedIds.has(row.id) && !approvedIds.has(row.id))
      .map((row) => row.id);
    const changedGameIds: string[] = [];
    if (toPlainFlip.length > 0) {
      const rows = await tx
        .update(game)
        .set({ isActive })
        .where(inArray(game.id, toPlainFlip))
        .returning({ id: game.id });
      changedGameIds.push(...rows.map((row) => row.id));
    }
    const approvedGameIds = await approveGames(
      tx,
      toApprove.map((row) => row.id),
    );
    changedGameIds.push(...approvedGameIds);

    const unplayableGameIds = isActive
      ? await unplayableAmong(tx, and(condition, eq(game.isActive, true)))
      : [];

    const dirtiedByGames = await markCategoriesRankDirtyForGames(tx, changedGameIds);
    const dirtiedByProviders = await markCategoriesRankDirtyForProviders(tx, changedProviderIds);
    const approvedByStatus = groupIdsByStatus(toApprove, new Set(approvedGameIds));

    if (changedGameIds.length > 0 || changedProviderIds.length > 0) {
      await deps.events.emitInTransaction(tx, 'gaming.games.bulk_updated', {
        operation: 'set_active',
        actorId,
        bulkOperationId,
        target: { gameIds, providerIds },
        isActive,
        changedGameIds: sortIds(changedGameIds),
        changedProviderIds: sortIds(changedProviderIds),
        affectedCategoryIds: sortIds([...new Set([...dirtiedByGames, ...dirtiedByProviders])]),
        notFound: { gameIds: notFoundGameIds, providerIds: notFoundProviderIds },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }
    for (const snapshot of changedProviderSnapshots) {
      await deps.events.emitInTransaction(tx, 'gaming.provider.updated', {
        providerId: snapshot.providerId,
        actorId,
        bulkOperationId,
        before: snapshot.before,
        after: snapshot.after,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }
    for (const [previousStatus, approvedIds] of approvedByStatus) {
      await deps.events.emitInTransaction(tx, 'gaming.games.reviewed', {
        actorId,
        decision: 'approve',
        previousStatus,
        gameIds: approvedIds,
        bulkOperationId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }

    return {
      notFoundGameIds,
      notFoundProviderIds,
      gamesUpdatedCount: changedGameIds.length,
      gamesUnchangedCount: games.length - changedGameIds.length - reviewSkipped.length,
      providersUpdatedCount: changedProviderIds.length,
      providersUnchangedCount: existingProviderIds.length - changedProviderIds.length,
      unplayableGameIds,
      reviewSkippedCount: reviewSkipped.length,
    };
  });

  return {
    games: {
      updatedCount: outcome.gamesUpdatedCount,
      unchangedCount: outcome.gamesUnchangedCount,
    },
    providers: {
      updatedCount: outcome.providersUpdatedCount,
      unchangedCount: outcome.providersUnchangedCount,
    },
    notFound: { gameIds: outcome.notFoundGameIds, providerIds: outcome.notFoundProviderIds },
    unplayableGameIds: outcome.unplayableGameIds,
    reviewSkippedCount: outcome.reviewSkippedCount,
  };
}

export function groupIdsByStatus(
  rows: readonly { id: string; reviewStatus: GameReviewStatus }[],
  keep: ReadonlySet<string>,
) {
  const grouped = new Map<'pending' | 'declined', string[]>();
  for (const row of rows) {
    if (keep.has(row.id) && isUnreviewed(row.reviewStatus)) {
      const ids = grouped.get(row.reviewStatus) ?? [];
      ids.push(row.id);
      grouped.set(row.reviewStatus, ids);
    }
  }
  return [...grouped].map(([status, ids]) => [status, sortIds(ids)] as const);
}
