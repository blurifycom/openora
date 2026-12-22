import {
  type ReplaceGameGeoRulesInput,
  type ReplaceGameGeoRulesResult,
  ReplaceGameGeoRulesInputSchema,
} from '@openora/core/contracts';
import { chunk, foldAsync, withAdvisoryXactLock } from '@openora/core/server';
import { gameGeoRuleSourceLockKey } from '../game-geo/with-game-geo-rule-locks.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { replaceGameGeoRuleBatch } from './replace-game-geo-rule-batch.js';

const GEO_RULE_SYNC_GAMES_PER_TX = 500;

export async function replaceGameGeoRules(
  deps: GeoDeps,
  input: ReplaceGameGeoRulesInput,
): Promise<ReplaceGameGeoRulesResult> {
  const { source, reason, rules } = ReplaceGameGeoRulesInputSchema.parse(input);
  const { notFoundGameIds, ...counts } = await foldAsync(chunk(rules, GEO_RULE_SYNC_GAMES_PER_TX), {
    seed: { inserted: 0, deleted: 0, notFoundGameIds: [] as string[] },
    step: async (total, batch) => {
      const outcome = await deps.drizzle.db.transaction((tx) =>
        withAdvisoryXactLock(tx, gameGeoRuleSourceLockKey(source), () =>
          replaceGameGeoRuleBatch(deps, { tx, source, batch, reason }),
        ),
      );
      for (const row of outcome.inserted) {
        deps.events.emit('compliance.game-geo-rule.upserted', {
          ruleId: row.id,
          gameId: row.gameId,
          countryCode: row.countryCode,
          reason: row.reason,
          before: null,
          after: row,
          actorId: null,
          auditRecorded: true,
        });
      }
      for (const row of outcome.deleted) {
        deps.events.emit('compliance.game-geo-rule.deleted', {
          ruleId: row.id,
          gameId: row.gameId,
          countryCode: row.countryCode,
          reason,
          before: row,
          after: null,
          actorId: null,
          auditRecorded: true,
        });
      }
      return {
        inserted: total.inserted + outcome.inserted.length,
        deleted: total.deleted + outcome.deleted.length,
        notFoundGameIds: [...total.notFoundGameIds, ...outcome.notFoundGameIds],
      };
    },
  });
  return { ...counts, notFoundGameIds: notFoundGameIds.toSorted() };
}
