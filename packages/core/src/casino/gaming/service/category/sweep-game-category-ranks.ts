import { sql, and, or, asc } from 'drizzle-orm';
import { type JobQueueAdapter, domainEventSchemas } from '@openora/core/contracts';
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

export function rankOnGameUpdated(deps: GameSortTriggerDeps, payload: unknown) {
  const parsed = domainEventSchemas['gaming.game.updated'].safeParse(payload);
  if (parsed.success) {
    enqueueCategoryRanks(deps, categoryRankTriggerIds(parsed.data.before, parsed.data.after));
  }
}

export function rankOnGamesBulkUpdated(deps: GameSortTriggerDeps, payload: unknown) {
  const parsed = domainEventSchemas['gaming.games.bulk_updated'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  if (parsed.data.operation === 'add_categories') {
    enqueueCategoryRanks(deps, parsed.data.categoryIds);
    return;
  }
  if (parsed.data.operation !== 'set_active') {
    return;
  }
  if (parsed.data.affectedCategoryIds !== undefined) {
    enqueueCategoryRanks(deps, parsed.data.affectedCategoryIds);
    return;
  }
  enqueueRankLookup(
    deps,
    Promise.all([
      categoryIdsForGameIds(deps.drizzle.db, parsed.data.changedGameIds),
      categoryIdsForProviderIds(deps.drizzle.db, parsed.data.changedProviderIds),
    ]).then(([byGame, byProvider]) => [...byGame, ...byProvider]),
  );
}

export function rankOnGamesChanged(deps: GameSortTriggerDeps, payload: unknown) {
  const parsed = domainEventSchemas['gaming.games.changed'].safeParse(payload);
  if (parsed.success) {
    enqueueRankLookup(deps, categoryIdsForGameIds(deps.drizzle.db, parsed.data.gameIds));
  }
}

export function rankOnProviderUpdated(deps: GameSortTriggerDeps, payload: unknown) {
  const parsed = domainEventSchemas['gaming.provider.updated'].safeParse(payload);
  if (parsed.success && parsed.data.before.isActive !== parsed.data.after.isActive) {
    enqueueRankLookup(deps, categoryIdsForProviderIds(deps.drizzle.db, [parsed.data.providerId]));
  }
}

export function rankOnGameAvailabilityChanged(deps: GameSortTriggerDeps, payload: unknown) {
  const parsed = domainEventSchemas['gaming.game.availability_changed'].safeParse(payload);
  if (parsed.success && parsed.data.before.isUnavailable !== parsed.data.after.isUnavailable) {
    enqueueRankLookup(deps, categoryIdsForGameIds(deps.drizzle.db, [parsed.data.gameId]));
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
