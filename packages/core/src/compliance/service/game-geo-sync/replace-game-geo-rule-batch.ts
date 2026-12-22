import { inArray, and, eq } from 'drizzle-orm';
import { game } from '@openora/core/casino/schema/gaming';
import { ReplaceGameGeoRulesInputSchema } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLocks, chunk, foldAsync } from '@openora/core/server';
import { gameGeoRule } from '../../schema/index.js';
import { geoRuleAuditEntry } from '../game-geo/geo-rule-audit-entry.js';
import { serializeGeoRule } from '../game-geo/serialize-geo-rule.js';
import { gameGeoRuleCountryLockKey } from '../game-geo/with-game-geo-rule-locks.js';
import type { GeoDeps } from '../shared/geo-deps.js';

type ReplaceGameGeoRulesBatch = ReturnType<typeof ReplaceGameGeoRulesInputSchema.parse>['rules'];

const GEO_RULE_SYNC_ROWS_PER_STATEMENT = 5000;

type GeoRuleRow = typeof gameGeoRule.$inferSelect;

type GameCountry = Pick<GeoRuleRow, 'gameId' | 'countryCode'>;

export function gameCountryKey(row: GameCountry) {
  return `${row.gameId}:${row.countryCode}`;
}

export function byGameAndCountry(a: GameCountry, b: GameCountry) {
  return a.gameId.localeCompare(b.gameId) || a.countryCode.localeCompare(b.countryCode);
}

async function matchBatchToGames(tx: DrizzleTx, batch: ReplaceGameGeoRulesBatch) {
  const requestedIds = batch.map((rule) => rule.gameId);
  const games = await tx.select({ id: game.id }).from(game).where(inArray(game.id, requestedIds));
  const foundGameIds = new Set(games.map((row) => row.id));
  return {
    foundGameIds: [...foundGameIds],
    notFoundGameIds: requestedIds.filter((gameId) => !foundGameIds.has(gameId)),
    wanted: batch
      .filter((rule) => foundGameIds.has(rule.gameId))
      .flatMap(({ gameId, countryCodes }) =>
        [...new Set(countryCodes)].map((countryCode) => ({ gameId, countryCode })),
      ),
  };
}

function deleteSourceRules(tx: DrizzleTx, source: string, ruleIds: string[]) {
  return foldAsync(chunk(ruleIds, GEO_RULE_SYNC_ROWS_PER_STATEMENT), {
    seed: [] as GeoRuleRow[],
    step: async (deleted, ids) => [
      ...deleted,
      ...(await tx
        .delete(gameGeoRule)
        .where(and(inArray(gameGeoRule.id, ids), eq(gameGeoRule.source, source)))
        .returning()),
    ],
  });
}

function insertSourceRules(
  tx: DrizzleTx,
  rules: GameCountry[],
  origin: Pick<GeoRuleRow, 'reason' | 'source'>,
) {
  return foldAsync(chunk(rules, GEO_RULE_SYNC_ROWS_PER_STATEMENT), {
    seed: [] as GeoRuleRow[],
    step: async (inserted, rows) => [
      ...inserted,
      ...(await tx
        .insert(gameGeoRule)
        .values(rows.map((rule) => ({ ...rule, ...origin })))
        .onConflictDoNothing({ target: [gameGeoRule.gameId, gameGeoRule.countryCode] })
        .returning()),
    ],
  });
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
  const { foundGameIds, notFoundGameIds, wanted } = await matchBatchToGames(tx, batch);
  if (foundGameIds.length === 0) {
    return { inserted: [], deleted: [], notFoundGameIds };
  }
  const ownedBySource = and(
    eq(gameGeoRule.source, source),
    inArray(gameGeoRule.gameId, foundGameIds),
  );
  const ownedCountries = await tx
    .selectDistinct({ countryCode: gameGeoRule.countryCode })
    .from(gameGeoRule)
    .where(ownedBySource);
  const countryCodes = [
    ...new Set([...wanted, ...ownedCountries].map(({ countryCode }) => countryCode)),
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
    const stale = owned.filter((row) => !wantedKeys.has(gameCountryKey(row)));
    const missing = wanted.filter((rule) => !ownedKeys.has(gameCountryKey(rule)));

    const deleted = await deleteSourceRules(
      tx,
      source,
      stale.map((row) => row.id),
    );
    const inserted = await insertSourceRules(tx, missing, { reason, source });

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
      inserted: inserted.map(serializeGeoRule).toSorted(byGameAndCountry),
      deleted: deleted.map(serializeGeoRule).toSorted(byGameAndCountry),
      notFoundGameIds,
    };
  });
}
