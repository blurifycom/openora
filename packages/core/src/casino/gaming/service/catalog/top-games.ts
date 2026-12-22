import { type AdminGameReporting, McpToolError, dayRangeInstants } from '@openora/core/contracts';
import {
  type TopProvidersInput,
  type TopProviders,
  resolveTopGamesRange,
  TOP_GAMES_MAX_CURRENCIES,
  type TopGamesInput,
  type TopGames,
} from '../../contract/index.js';

export async function topGames(
  reporting: AdminGameReporting,
  { currency, gameType, sortBy, sortDir, limit, ...dates }: TopGamesInput,
  now = new Date(),
): Promise<TopGames> {
  if (!reporting.rankGamesPerCurrency) {
    throw new McpToolError('report_unavailable');
  }
  const range = resolveTopGamesRange(dates, now);
  const { from, to } = dayRangeInstants(range);
  const ranking = await reporting.rankGamesPerCurrency({
    dateFrom: from,
    dateTo: to,
    ...(currency ? { currency: currency.toUpperCase() } : {}),
    ...(gameType ? { gameType } : {}),
    sortBy,
    sortDir,
    limit,
    maxCurrencies: TOP_GAMES_MAX_CURRENCIES,
  });
  return { ...range, sortBy, sortDir, ...ranking };
}

export async function topProviders(
  reporting: AdminGameReporting,
  { currency, gameType, sortBy, sortDir, limit, ...dates }: TopProvidersInput,
  now = new Date(),
): Promise<TopProviders> {
  if (!reporting.rankProvidersPerCurrency) {
    throw new McpToolError('report_unavailable');
  }
  const range = resolveTopGamesRange(dates, now);
  const { from, to } = dayRangeInstants(range);
  const ranking = await reporting.rankProvidersPerCurrency({
    dateFrom: from,
    dateTo: to,
    ...(currency ? { currency: currency.toUpperCase() } : {}),
    ...(gameType ? { gameType } : {}),
    sortBy,
    sortDir,
    limit,
    maxCurrencies: TOP_GAMES_MAX_CURRENCIES,
  });
  return { ...range, sortBy, sortDir, ...ranking };
}
