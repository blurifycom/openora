import { and, inArray, eq, ne } from 'drizzle-orm';
import { type User, type ClientMeta, GEO_RULE_ADMIN_SOURCE } from '@openora/core/contracts';
import type { BulkGameGeoRuleInput, BulkRestrictGameGeoRulesOutput } from '../../contract/index.js';
import { gameGeoRule } from '../../schema/index.js';
import { geoRuleAuditEntry } from '../game-geo/geo-rule-audit-entry.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { bulkWriteGameGeoRules, serializeBulkGeoRules } from './bulk-write-game-geo-rules.js';

export async function bulkRestrictGameGeoRules(
  deps: GeoDeps,
  input: BulkGameGeoRuleInput,
  actorId: User['id'],
  meta: ClientMeta,
): Promise<BulkRestrictGameGeoRulesOutput> {
  const outcome = await bulkWriteGameGeoRules(deps, {
    operation: 'restrict',
    input,
    actorId,
    meta,
    write: async (tx, games) => {
      if (games.length === 0) {
        return { rules: [], takenOverRules: [] };
      }
      const takenOver = await tx
        .select()
        .from(gameGeoRule)
        .where(
          and(
            inArray(
              gameGeoRule.gameId,
              games.map((row) => row.id),
            ),
            eq(gameGeoRule.countryCode, input.countryCode),
            ne(gameGeoRule.source, GEO_RULE_ADMIN_SOURCE),
          ),
        );
      const rows = await tx
        .insert(gameGeoRule)
        .values(
          games.map((row) => ({
            gameId: row.id,
            countryCode: input.countryCode,
            reason: input.reason,
          })),
        )
        .onConflictDoUpdate({
          target: [gameGeoRule.gameId, gameGeoRule.countryCode],
          set: { reason: input.reason, source: GEO_RULE_ADMIN_SOURCE, updatedAt: new Date() },
          setWhere: ne(gameGeoRule.source, GEO_RULE_ADMIN_SOURCE),
        })
        .returning();
      return {
        rules: serializeBulkGeoRules(rows),
        takenOverRules: takenOver.map(geoRuleAuditEntry),
      };
    },
  });

  return {
    changed: outcome.rules.length,
    unchanged: outcome.matchedCount - outcome.rules.length,
    notFound: outcome.notFound,
  };
}
