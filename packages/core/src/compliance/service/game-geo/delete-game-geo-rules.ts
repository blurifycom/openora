import { and, eq, inArray } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import type { DeleteGameGeoRulesInput } from '../../contract/index.js';
import { gameGeoRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { GameGeoRuleNotFoundError } from './game-geo.errors.js';
import { missingCountryCodes, serializeGeoRule } from './serialize-geo-rule.js';
import { withGameGeoRuleLocks } from './with-game-geo-rule-locks.js';

export async function deleteGameGeoRules(
  deps: GeoDeps,
  input: DeleteGameGeoRulesInput,
  actorId: User['id'],
  meta: ClientMeta,
) {
  const countryCodes = [...new Set(input.countryCodes)].toSorted();
  const deleted = await deps.drizzle.db.transaction((tx) =>
    withGameGeoRuleLocks(tx, input.gameId, countryCodes, async () => {
      const rows = await tx
        .delete(gameGeoRule)
        .where(
          and(eq(gameGeoRule.gameId, input.gameId), inArray(gameGeoRule.countryCode, countryCodes)),
        )
        .returning();
      const missing = missingCountryCodes(countryCodes, rows);
      if (missing.length > 0) {
        throw new GameGeoRuleNotFoundError(`${input.gameId}:${missing.join(',')}`);
      }
      const removed = rows
        .map(serializeGeoRule)
        .toSorted((a, b) => a.countryCode.localeCompare(b.countryCode));
      for (const before of removed) {
        await deps.events.emitInTransaction(tx, 'compliance.game-geo-rule.deleted', {
          ruleId: before.id,
          gameId: before.gameId,
          countryCode: before.countryCode,
          reason: input.reason,
          before,
          after: null,
          actorId,
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      }
      return removed;
    }),
  );

  return deleted;
}
