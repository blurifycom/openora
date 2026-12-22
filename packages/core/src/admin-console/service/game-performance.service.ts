import { DAY_MS, countGranularityBuckets } from '@openora/core/contracts';
import type { GamePerformanceFilter, GamePerformanceTrendFilter } from '../contract/index.js';
import { GamePerformanceTrendRangeError, GameNotFoundError } from './backoffice.errors.js';
import type { BackofficeDeps } from './get-stats.service.js';

const DEFAULT_TREND_RANGE_DAYS = 30;

const MAX_TREND_BUCKETS = 366;

export async function getGamePerformance(deps: BackofficeDeps, filter: GamePerformanceFilter) {
  return deps.gameReporting.listGamePerformance({
    dateFrom: filter.dateFrom ? new Date(filter.dateFrom) : undefined,
    dateTo: filter.dateTo ? new Date(filter.dateTo) : undefined,
    gameType: filter.gameType,
    currency: filter.currency,
    sortBy: filter.sortBy,
    sortDir: filter.sortDir,
  });
}

export async function getGamePerformanceTrend(
  deps: BackofficeDeps,
  filter: GamePerformanceTrendFilter,
) {
  const dateTo = filter.dateTo ? new Date(filter.dateTo) : new Date();
  const dateFrom = filter.dateFrom
    ? new Date(filter.dateFrom)
    : new Date(dateTo.getTime() - DEFAULT_TREND_RANGE_DAYS * DAY_MS);
  if (dateFrom > dateTo) {
    throw new GamePerformanceTrendRangeError('dateFrom must be before or equal to dateTo');
  }
  if (countGranularityBuckets(dateFrom, dateTo, filter.granularity) > MAX_TREND_BUCKETS) {
    throw new GamePerformanceTrendRangeError(
      `range spans more than ${MAX_TREND_BUCKETS} ${filter.granularity} buckets; narrow it or use a coarser granularity`,
    );
  }
  const trend = await deps.gameReporting.getGamePerformanceTrend({
    gameId: filter.gameId,
    dateFrom,
    dateTo,
    granularity: filter.granularity,
    currency: filter.currency,
  });
  if (!trend) {
    throw new GameNotFoundError(filter.gameId);
  }
  return trend;
}
