import { type DrizzleTx } from '@openora/core/server';
import { and, inArray, ne, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type {
  GameProviderAggregatorMapping,
  GameReviewStatus,
  Uuid,
} from '@openora/core/contracts';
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

async function flipProviders(tx: DrizzleTx, providerIds: string[], isActive: boolean) {
  if (providerIds.length === 0) {
    return [];
  }
  const rows = await tx
    .update(gameProvider)
    .set({ isActive })
    .where(and(inArray(gameProvider.id, providerIds), ne(gameProvider.isActive, isActive)))
    .returning({ id: gameProvider.id });
  return rows.map((row) => row.id);
}

async function flipGames(tx: DrizzleTx, gameIds: string[], isActive: boolean) {
  if (gameIds.length === 0) {
    return [];
  }
  const rows = await tx
    .update(game)
    .set({ isActive })
    .where(inArray(game.id, gameIds))
    .returning({ id: game.id });
  return rows.map((row) => row.id);
}

async function setProvidersActive(
  tx: DrizzleTx,
  providerRows: Awaited<ReturnType<typeof resolveGameScope>>['providerRows'],
  mappingsByProvider: ReadonlyMap<string, GameProviderAggregatorMapping[]>,
  isActive: boolean,
) {
  const changedProviderIds = await flipProviders(
    tx,
    providerRows.map((row) => row.id),
    isActive,
  );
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
  return { changedProviderIds, changedProviderSnapshots };
}

async function setScopedGamesActive(
  tx: DrizzleTx,
  games: Awaited<ReturnType<typeof resolveGameScope>>['games'],
  namedGameIds: ReadonlySet<string>,
  isActive: boolean,
) {
  const toFlip = games.filter((row) => row.isActive !== isActive);
  const unreviewed = isActive ? toFlip.filter((row) => isUnreviewed(row.reviewStatus)) : [];
  const toApprove = unreviewed.filter((row) => namedGameIds.has(row.id));
  const reviewSkipped = unreviewed.filter((row) => !namedGameIds.has(row.id));
  const reviewSkippedIds = new Set(reviewSkipped.map((row) => row.id));
  const approvedIds = new Set(toApprove.map((row) => row.id));
  const toPlainFlip = toFlip
    .filter((row) => !reviewSkippedIds.has(row.id) && !approvedIds.has(row.id))
    .map((row) => row.id);
  const flippedGameIds = await flipGames(tx, toPlainFlip, isActive);
  const approvedGameIds = await approveGames(
    tx,
    toApprove.map((row) => row.id),
  );
  const changedGameIds = [...flippedGameIds, ...approvedGameIds];
  return {
    changedGameIds,
    approvedByStatus: groupIdsByStatus(toApprove, new Set(approvedGameIds)),
    reviewSkippedCount: reviewSkipped.length,
  };
}

async function emitActivation(
  events: GameBulkDeps['events'],
  tx: DrizzleTx,
  {
    actor: { actorId, ip, userAgent },
    bulkOperationId,
    isActive,
    target,
    changedGameIds,
    changedProviderIds,
    affectedCategoryIds,
    notFound,
    changedProviderSnapshots,
    approvedByStatus,
  }: {
    actor: { actorId: CatalogActor['actorId']; ip: string | null; userAgent: string | null };
    bulkOperationId: Uuid;
    isActive: boolean;
    target: { gameIds: string[]; providerIds: string[] };
    changedGameIds: string[];
    changedProviderIds: string[];
    affectedCategoryIds: string[];
    notFound: { gameIds: string[]; providerIds: string[] };
    changedProviderSnapshots: Awaited<
      ReturnType<typeof setProvidersActive>
    >['changedProviderSnapshots'];
    approvedByStatus: ReturnType<typeof groupIdsByStatus>;
  },
) {
  if (changedGameIds.length > 0 || changedProviderIds.length > 0) {
    await events.emitInTransaction(tx, 'gaming.games.bulk_updated', {
      operation: 'set_active',
      actorId,
      bulkOperationId,
      target,
      isActive,
      changedGameIds: sortIds(changedGameIds),
      changedProviderIds: sortIds(changedProviderIds),
      affectedCategoryIds: sortIds([...new Set(affectedCategoryIds)]),
      notFound,
      ip,
      userAgent,
    });
  }
  for (const snapshot of changedProviderSnapshots) {
    await events.emitInTransaction(tx, 'gaming.provider.updated', {
      providerId: snapshot.providerId,
      actorId,
      bulkOperationId,
      before: snapshot.before,
      after: snapshot.after,
      ip,
      userAgent,
    });
  }
  for (const [previousStatus, gameIds] of approvedByStatus) {
    await events.emitInTransaction(tx, 'gaming.games.reviewed', {
      actorId,
      decision: 'approve',
      previousStatus,
      gameIds,
      bulkOperationId,
      ip,
      userAgent,
    });
  }
}

export async function setGamesActive(
  deps: GameBulkDeps,
  { isActive, actorId, ip, userAgent, ...target }: SetGamesActiveInput & CatalogActor,
) {
  const gameIds = sortIds(dedupe(target.gameIds));
  const providerIds = sortIds(dedupe(target.providerIds));
  const condition = targetCondition(gameIds, providerIds);
  const bulkOperationId = randomUUID();

  return deps.drizzle.db.transaction(async (tx) => {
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

    const { changedProviderIds, changedProviderSnapshots } = await setProvidersActive(
      tx,
      providerRows,
      mappingsByProvider,
      isActive,
    );

    const { changedGameIds, approvedByStatus, reviewSkippedCount } = await setScopedGamesActive(
      tx,
      games,
      new Set(gameIds),
      isActive,
    );

    const unplayableGameIds = isActive
      ? await unplayableAmong(tx, and(condition, eq(game.isActive, true)))
      : [];

    const dirtiedByGames = await markCategoriesRankDirtyForGames(tx, changedGameIds);
    const dirtiedByProviders = await markCategoriesRankDirtyForProviders(tx, changedProviderIds);

    await emitActivation(deps.events, tx, {
      actor: { actorId, ip: ip ?? null, userAgent: userAgent ?? null },
      bulkOperationId,
      isActive,
      target: { gameIds, providerIds },
      changedGameIds,
      changedProviderIds,
      affectedCategoryIds: [...dirtiedByGames, ...dirtiedByProviders],
      notFound: { gameIds: notFoundGameIds, providerIds: notFoundProviderIds },
      changedProviderSnapshots,
      approvedByStatus,
    });

    return {
      games: {
        updatedCount: changedGameIds.length,
        unchangedCount: games.length - changedGameIds.length - reviewSkippedCount,
      },
      providers: {
        updatedCount: changedProviderIds.length,
        unchangedCount: existingProviderIds.length - changedProviderIds.length,
      },
      notFound: { gameIds: notFoundGameIds, providerIds: notFoundProviderIds },
      unplayableGameIds,
      reviewSkippedCount,
    };
  });
}

export function groupIdsByStatus(
  rows: readonly { id: string; reviewStatus: GameReviewStatus }[],
  keep: ReadonlySet<string>,
) {
  const kept = rows.flatMap(({ id, reviewStatus }) =>
    keep.has(id) && isUnreviewed(reviewStatus) ? [{ id, reviewStatus }] : [],
  );
  return [...new Set(kept.map((row) => row.reviewStatus))].map(
    (status) =>
      [
        status,
        sortIds(kept.filter((row) => row.reviewStatus === status).map((row) => row.id)),
      ] as const,
  );
}
