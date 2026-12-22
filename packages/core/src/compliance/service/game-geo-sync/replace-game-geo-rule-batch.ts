import { inArray, and, eq } from 'drizzle-orm';
import { game } from '@openora/core/casino/schema/gaming';
import { ReplaceGameGeoRulesInputSchema } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLocks, chunk } from '@openora/core/server';
import { gameGeoRule } from '../../schema/index.js';
import { geoRuleAuditEntry } from '../game-geo/geo-rule-audit-entry.js';
import { serializeGeoRule } from '../game-geo/serialize-geo-rule.js';
import { gameGeoRuleCountryLockKey } from '../game-geo/with-game-geo-rule-locks.js';
import type { GeoDeps } from '../shared/geo-deps.js';

type ReplaceGameGeoRulesBatch = ReturnType<typeof ReplaceGameGeoRulesInputSchema.parse>['rules'];

const GEO_RULE_SYNC_ROWS_PER_STATEMENT = 5000;

type GameCountry = Pick<typeof gameGeoRule.$inferSelect, 'gameId' | 'countryCode'>;

export function gameCountryKey(row: GameCountry) {
  return `${row.gameId}:${row.countryCode}`;
}

export function byGameAndCountry(a: GameCountry, b: GameCountry) {
  return a.gameId.localeCompare(b.gameId) || a.countryCode.localeCompare(b.countryCode);
}

export async function replaceGameGeoRuleBatch(
  deps: GeoDeps,
  {
    tx,
    source,
    batch,
    reason,
  }: { tx: DrizzleTx; source: string; batch: ReplaceGameGeoRulesBatch; reason: string },
) {
  const foundGameIds = new Set(
    (
      await tx
        .select({ id: game.id })
        .from(game)
        .where(
          inArray(
            game.id,
            batch.map((rule) => rule.gameId),
          ),
        )
    ).map((row) => row.id),
  );
  const notFoundGameIds = batch
    .map((rule) => rule.gameId)
    .filter((gameId) => !foundGameIds.has(gameId));
  const wanted = batch
    .filter((rule) => foundGameIds.has(rule.gameId))
    .flatMap((rule) =>
      [...new Set(rule.countryCodes)].map((countryCode) => ({
        gameId: rule.gameId,
        countryCode,
      })),
    );
  if (foundGameIds.size === 0) {
    return { inserted: [], deleted: [], notFoundGameIds };
  }
  const ownedBySource = and(
    eq(gameGeoRule.source, source),
    inArray(gameGeoRule.gameId, [...foundGameIds]),
  );

  const ownedCountries = await tx
    .selectDistinct({ countryCode: gameGeoRule.countryCode })
    .from(gameGeoRule)
    .where(ownedBySource);
  const countryCodes = [
    ...new Set([
      ...wanted.map((rule) => rule.countryCode),
      ...ownedCountries.map((row) => row.countryCode),
    ]),
  ];

  return withAdvisoryXactLocks(tx, countryCodes.map(gameGeoRuleCountryLockKey), async () => {
    const owned = await tx
      .select({
        id: gameGeoRule.id,
        gameId: gameGeoRule.gameId,
        countryCode: gameGeoRule.countryCode,
      })
      .from(gameGeoRule)
      .where(and(ownedBySource, inArray(gameGeoRule.countryCode, countryCodes)));
    const wantedKeys = new Set(wanted.map(gameCountryKey));
    const ownedKeys = new Set(owned.map(gameCountryKey));

    const deleted: (typeof gameGeoRule.$inferSelect)[] = [];
    const staleIds = owned
      .filter((row) => !wantedKeys.has(gameCountryKey(row)))
      .map((row) => row.id);
    for (const ids of chunk(staleIds, GEO_RULE_SYNC_ROWS_PER_STATEMENT)) {
      deleted.push(
        ...(await tx
          .delete(gameGeoRule)
          .where(and(inArray(gameGeoRule.id, ids), eq(gameGeoRule.source, source)))
          .returning()),
      );
    }

    const inserted: (typeof gameGeoRule.$inferSelect)[] = [];
    const missing = wanted.filter((rule) => !ownedKeys.has(gameCountryKey(rule)));
    for (const rows of chunk(missing, GEO_RULE_SYNC_ROWS_PER_STATEMENT)) {
      inserted.push(
        ...(await tx
          .insert(gameGeoRule)
          .values(rows.map((rule) => ({ ...rule, reason, source })))
          .onConflictDoNothing({ target: [gameGeoRule.gameId, gameGeoRule.countryCode] })
          .returning()),
      );
    }

    if (inserted.length > 0 || deleted.length > 0) {
      await deps.audit.recordInTransaction(tx, {
        actorId: null,
        actorType: 'system',
        action: 'compliance.game-geo-rules.synced',
        resourceType: 'game-geo-rule',
        resourceId: null,
        before: deleted.length > 0 ? { removedRules: deleted.map(geoRuleAuditEntry) } : null,
        after: { source, reason, insertedRules: inserted.map(geoRuleAuditEntry) },
      });
    }

    return {
      inserted: inserted.map(serializeGeoRule).sort(byGameAndCountry),
      deleted: deleted.map(serializeGeoRule).sort(byGameAndCountry),
      notFoundGameIds,
    };
  });
}
