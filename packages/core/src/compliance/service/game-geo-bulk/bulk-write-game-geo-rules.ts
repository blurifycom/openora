import { type User, type ClientMeta, GAME_BULK_CAP } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import type { BulkGameGeoRuleInput } from '../../contract/index.js';
import { gameGeoRule } from '../../schema/index.js';
import { geoRuleAuditEntry } from '../game-geo/geo-rule-audit-entry.js';
import { serializeGeoRule } from '../game-geo/serialize-geo-rule.js';
import { gameGeoRuleCountryLockKey } from '../game-geo/with-game-geo-rule-locks.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { resolveBulkGeoScope, assertWithinGeoCap } from './resolve-bulk-geo-scope.js';

export function serializeBulkGeoRules(rows: (typeof gameGeoRule.$inferSelect)[]) {
  return rows.map(serializeGeoRule).toSorted((a, b) => a.gameId.localeCompare(b.gameId));
}

type BulkGeoResult = {
  rules: ReturnType<typeof serializeBulkGeoRules>;
  takenOverRules?: ReturnType<typeof geoRuleAuditEntry>[];
};

type BulkGeoOperation = 'restrict' | 'unrestrict';

function rulesBefore(operation: BulkGeoOperation, { rules, takenOverRules }: BulkGeoResult) {
  if (operation === 'unrestrict') {
    return {
      removedRules: rules.map(({ id, gameId, reason, source }) => ({
        ruleId: id,
        gameId,
        reason,
        source,
      })),
    };
  }
  return takenOverRules?.length ? { takenOverRules } : null;
}

export async function bulkWriteGameGeoRules<T extends BulkGeoResult>(
  deps: GeoDeps,
  {
    operation,
    input,
    actorId,
    meta,
    write,
  }: {
    operation: BulkGeoOperation;
    input: BulkGameGeoRuleInput;
    actorId: User['id'];
    meta: ClientMeta;
    write: (tx: DrizzleTx, games: { id: string; providerId: string }[]) => Promise<T>;
  },
) {
  const gameIds = [...new Set(input.gameIds ?? [])].toSorted();
  const providerIds = [...new Set(input.providerIds ?? [])].toSorted();

  return deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, gameGeoRuleCountryLockKey(input.countryCode), async () => {
      const { games, notFoundGameIds, notFoundProviderIds } = await resolveBulkGeoScope(
        tx,
        gameIds,
        providerIds,
        GAME_BULK_CAP + 1,
      );
      await assertWithinGeoCap(tx, gameIds, providerIds, games.length);
      const result = await write(tx, games);
      const notFound = { gameIds: notFoundGameIds, providerIds: notFoundProviderIds };
      if (result.rules.length > 0) {
        const change = {
          operation,
          countryCode: input.countryCode,
          reason: input.reason,
          changedGameIds: result.rules.map((rule) => rule.gameId),
          target: { gameIds, providerIds },
          notFound,
        };
        await deps.audit.recordInTransaction(tx, {
          actorId,
          actorType: 'admin',
          action: 'compliance.game-geo-rules.bulk_updated',
          resourceType: 'game-geo-rule',
          resourceId: null,
          before: rulesBefore(operation, result),
          after: change,
          ...meta,
        });
        await deps.events.emitInTransaction(tx, 'compliance.game-geo-rules.bulk_updated', {
          ...change,
          actorId,
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      }
      return { ...result, matchedCount: games.length, notFound };
    }),
  );
}
