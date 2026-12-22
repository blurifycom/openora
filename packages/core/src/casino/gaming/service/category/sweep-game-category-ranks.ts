import { sql, and, or, asc } from 'drizzle-orm';
import { type JobQueueAdapter, type DomainEventPayload } from '@openora/core/contracts';
import { createLogger } from '@openora/core/server';
import {
  categoryRankTriggerIds,
  categoryIdsForGameIds,
  categoryIdsForProviderIds,
  rankDirtyPatch,
  isRankDirty,
} from '../../../shared/game-catalog.js';
import {
  RANK_RETRY_BASE_MS,
  RANK_RETRY_MAX_MS,
  GAME_CATEGORY_RANK_QUEUE,
  GAME_CATEGORY_RANK_SWEEP_QUEUE,
  RANK_SWEEP_INTERVAL_MS,
  RANK_SWEEP_BATCH_LIMIT,
} from '../../contract/index.js';
import { gameCategory, type GameCategory } from '../../schema/index.js';
import type { GameSortTriggerDeps } from '../shared/deps.js';

const logger = createLogger('gaming');

function retryDue() {
  return sql`(${gameCategory.rankFailures} = 0 OR ${gameCategory.rankDirtyAt} <= now() - make_interval(secs => least(${RANK_RETRY_BASE_MS / 1000}::float8 * power(2, least(${gameCategory.rankFailures} - 1, 30)), ${RANK_RETRY_MAX_MS / 1000}::float8)))`;
}

export function enqueueGameCategoryRank(
  jobQueue: JobQueueAdapter,
  categoryId: GameCategory['id'],
): void {
  void jobQueue.enqueue(GAME_CATEGORY_RANK_QUEUE, { categoryId }).catch((err: unknown) => {
    logger.error({ err, categoryId }, 'gaming.category.rank enqueue failed');
  });
}

function enqueueCategoryRanks(
  deps: GameSortTriggerDeps,
  categoryIds: readonly GameCategory['id'][],
) {
  for (const categoryId of new Set(categoryIds)) {
    enqueueGameCategoryRank(deps.jobQueue, categoryId);
  }
}

function enqueueRankLookup(deps: GameSortTriggerDeps, lookup: Promise<GameCategory['id'][]>) {
  void lookup
    .then((categoryIds) => enqueueCategoryRanks(deps, categoryIds))
    .catch((err: unknown) => {
      logger.error({ err }, 'gaming.category.rank trigger lookup failed');
    });
}

export function rankOnGameUpdated(
  deps: GameSortTriggerDeps,
  payload: DomainEventPayload<'gaming.game.updated'>,
) {
  enqueueCategoryRanks(deps, categoryRankTriggerIds(payload.before, payload.after));
}

export function rankOnGamesBulkUpdated(
  deps: GameSortTriggerDeps,
  payload: DomainEventPayload<'gaming.games.bulk_updated'>,
) {
  if (payload.operation === 'add_categories') {
    enqueueCategoryRanks(deps, payload.categoryIds);
    return;
  }
  if (payload.operation !== 'set_active') {
    return;
  }
  if (payload.affectedCategoryIds !== undefined) {
    enqueueCategoryRanks(deps, payload.affectedCategoryIds);
    return;
  }
  enqueueRankLookup(
    deps,
    Promise.all([
      categoryIdsForGameIds(deps.drizzle.db, payload.changedGameIds),
      categoryIdsForProviderIds(deps.drizzle.db, payload.changedProviderIds),
    ]).then(([byGame, byProvider]) => [...byGame, ...byProvider]),
  );
}

export function rankOnGamesChanged(
  deps: GameSortTriggerDeps,
  payload: DomainEventPayload<'gaming.games.changed'>,
) {
  enqueueRankLookup(deps, categoryIdsForGameIds(deps.drizzle.db, payload.gameIds));
}

export function rankOnProviderUpdated(
  deps: GameSortTriggerDeps,
  payload: DomainEventPayload<'gaming.provider.updated'>,
) {
  if (payload.before.isActive !== payload.after.isActive) {
    enqueueRankLookup(deps, categoryIdsForProviderIds(deps.drizzle.db, [payload.providerId]));
  }
}

export function rankOnGameAvailabilityChanged(
  deps: GameSortTriggerDeps,
  payload: DomainEventPayload<'gaming.game.availability_changed'>,
) {
  if (payload.before.isUnavailable !== payload.after.isUnavailable) {
    enqueueRankLookup(deps, categoryIdsForGameIds(deps.drizzle.db, [payload.gameId]));
  }
}

export function scheduleRankSweep(deps: GameSortTriggerDeps) {
  void deps.jobQueue
    .schedule(
      GAME_CATEGORY_RANK_SWEEP_QUEUE,
      'gaming-category-rank-sweep',
      {},
      {
        everyMs: RANK_SWEEP_INTERVAL_MS,
      },
    )
    .catch((err: unknown) => {
      logger.error({ err }, 'gaming.category.rank-sweep schedule failed');
    });
}

async function markStaleRefreshingSorts(deps: GameSortTriggerDeps) {
  const stale = deps.catalog
    .list()
    .flatMap(({ key, refreshIntervalMs }) =>
      refreshIntervalMs === undefined
        ? []
        : [
            sql`(${gameCategory.sortKey} = ${key} AND ${gameCategory.rankedAt} < now() - make_interval(secs => ${refreshIntervalMs / 1000}::float8))`,
          ],
    );
  if (stale.length === 0) {
    return;
  }
  await deps.drizzle.db
    .update(gameCategory)
    .set({ ...rankDirtyPatch(), updatedAt: sql`${gameCategory.updatedAt}` })
    .where(and(sql`NOT (${isRankDirty()})`, or(...stale)));
}

export async function sweepGameCategoryRanks(deps: GameSortTriggerDeps) {
  await markStaleRefreshingSorts(deps).catch((err: unknown) => {
    logger.error({ err }, 'gaming.category.rank-sweep refresh marking failed');
  });
  const dirty = await deps.drizzle.db
    .select({ id: gameCategory.id })
    .from(gameCategory)
    .where(and(isRankDirty(), retryDue()))
    .orderBy(asc(gameCategory.rankDirtyAt), asc(gameCategory.id))
    .limit(RANK_SWEEP_BATCH_LIMIT);
  enqueueCategoryRanks(
    deps,
    dirty.map(({ id }) => id),
  );
}
