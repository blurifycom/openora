import { eq, sql, exists, and } from 'drizzle-orm';
import { game } from '@openora/core/casino/schema/gaming';
import { type GameGeoCheckInput, ADDRESS_BLOCKED_REASON } from '@openora/core/contracts';
import { providerGeoRule, gameGeoRule } from '../../schema/index.js';
import { geoCheck } from '../geo-check/geo-check.js';
import type { GeoDeps } from '../shared/geo-deps.js';

export async function checkGame(deps: GeoDeps, input: GameGeoCheckInput) {
  const globalDecision = await geoCheck(deps, input.ipAddress);
  if (!globalDecision.allowed) {
    return {
      allowed: false as const,
      countryCode: globalDecision.countryCode,
      reason:
        globalDecision.reason === ADDRESS_BLOCKED_REASON
          ? ('address_blocked' as const)
          : globalDecision.countryCode
            ? ('global_block' as const)
            : ('geo_unresolved' as const),
    };
  }

  const { countryCode } = globalDecision;
  const matchesCountry = (
    column: typeof providerGeoRule.countryCode | typeof gameGeoRule.countryCode,
  ) => (countryCode ? eq(column, countryCode) : undefined);
  const [rules] = await deps.drizzle.db
    .select({
      providerRule: sql<boolean>`${exists(
        deps.drizzle.db
          .select({ id: providerGeoRule.id })
          .from(providerGeoRule)
          .where(
            and(
              eq(providerGeoRule.providerId, game.providerId),
              matchesCountry(providerGeoRule.countryCode),
            ),
          ),
      )}`,
      gameRule: sql<boolean>`${exists(
        deps.drizzle.db
          .select({ id: gameGeoRule.id })
          .from(gameGeoRule)
          .where(and(eq(gameGeoRule.gameId, game.id), matchesCountry(gameGeoRule.countryCode))),
      )}`,
    })
    .from(game)
    .where(eq(game.id, input.gameId));

  if (!rules) {
    return { allowed: false as const, countryCode: null, reason: 'game_not_found' as const };
  }
  if (!countryCode) {
    return rules.providerRule || rules.gameRule
      ? { allowed: false as const, countryCode: null, reason: 'geo_unresolved' as const }
      : { allowed: true as const, countryCode: null, reason: null };
  }
  if (rules.providerRule) {
    return { allowed: false as const, countryCode, reason: 'provider_block' as const };
  }
  if (rules.gameRule) {
    return { allowed: false as const, countryCode, reason: 'game_block' as const };
  }

  return { allowed: true as const, countryCode, reason: null };
}
