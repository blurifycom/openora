import { type AnyColumn, sql, and, eq } from 'drizzle-orm';
import type { GameGeoRules } from '@openora/core/contracts';
import { gameGeoRule, providerGeoRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';

export async function listGeoRulePairs(
  deps: GeoDeps,
  filter: { countries?: readonly string[]; gameIds?: readonly string[]; source?: string } = {},
): Promise<GameGeoRules> {
  const { countries, gameIds, source } = filter;
  const db = deps.drizzle.db;
  const inCountries = (column: AnyColumn) =>
    countries ? sql`${column} = ANY(${sql.param([...countries])}::text[])` : undefined;
  const [games, providers] = await Promise.all([
    db
      .selectDistinct({
        gameId: gameGeoRule.gameId,
        countryCode: gameGeoRule.countryCode,
        source: gameGeoRule.source,
      })
      .from(gameGeoRule)
      .where(
        and(
          inCountries(gameGeoRule.countryCode),
          gameIds
            ? sql`${gameGeoRule.gameId} = ANY(${sql.param([...gameIds])}::uuid[])`
            : undefined,
          source === undefined ? undefined : eq(gameGeoRule.source, source),
        ),
      ),
    db
      .selectDistinct({
        providerId: providerGeoRule.providerId,
        countryCode: providerGeoRule.countryCode,
      })
      .from(providerGeoRule)
      .where(inCountries(providerGeoRule.countryCode)),
  ]);
  return { games, providers };
}
