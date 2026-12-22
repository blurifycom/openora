import { and, inArray, eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import type {
  BulkGameGeoRuleInput,
  BulkUnrestrictGameGeoRulesOutput,
} from '../../contract/index.js';
import { gameGeoRule, providerGeoRule } from '../../schema/index.js';
import { listGloballyBlockedCountries } from '../country-rule/list-globally-blocked-countries.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { bulkWriteGameGeoRules, serializeBulkGeoRules } from './bulk-write-game-geo-rules.js';

export async function bulkUnrestrictGameGeoRules(
  deps: GeoDeps,
  input: BulkGameGeoRuleInput,
  actorId: User['id'],
  meta: ClientMeta,
): Promise<BulkUnrestrictGameGeoRulesOutput> {
  const outcome = await bulkWriteGameGeoRules(deps, {
    operation: 'unrestrict',
    input,
    actorId,
    meta,
    write: async (tx, games) => {
      if (games.length === 0) {
        return { rules: [], stillBlockedByProvider: 0 };
      }
      const rows = await tx
        .delete(gameGeoRule)
        .where(
          and(
            inArray(
              gameGeoRule.gameId,
              games.map((row) => row.id),
            ),
            eq(gameGeoRule.countryCode, input.countryCode),
          ),
        )
        .returning();

      const blockingProviders = await tx
        .select({ providerId: providerGeoRule.providerId })
        .from(providerGeoRule)
        .where(
          and(
            inArray(providerGeoRule.providerId, [...new Set(games.map((row) => row.providerId))]),
            eq(providerGeoRule.countryCode, input.countryCode),
          ),
        );
      const blockingProviderIds = new Set(blockingProviders.map((row) => row.providerId));

      return {
        rules: serializeBulkGeoRules(rows),
        stillBlockedByProvider: games.filter((row) => blockingProviderIds.has(row.providerId))
          .length,
      };
    },
  });

  const globallyBlocked = (await listGloballyBlockedCountries(deps)).includes(input.countryCode);

  return {
    changed: outcome.rules.length,
    unchanged: outcome.matchedCount - outcome.rules.length,
    stillBlockedByProvider: outcome.stillBlockedByProvider,
    globallyBlocked,
    notFound: outcome.notFound,
  };
}
