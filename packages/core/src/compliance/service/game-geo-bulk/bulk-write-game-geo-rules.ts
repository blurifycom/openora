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
  return rows.map(serializeGeoRule).sort((a, b) => a.gameId.localeCompare(b.gameId));
}

export async function bulkWriteGameGeoRules<
  T extends {
    rules: ReturnType<typeof serializeBulkGeoRules>;
    takenOverRules?: ReturnType<typeof geoRuleAuditEntry>[];
  },
>(
  deps: GeoDeps,
  {
    operation,
    input,
    actorId,
    meta,
    write,
  }: {
    operation: 'restrict' | 'unrestrict';
    input: BulkGameGeoRuleInput;
    actorId: User['id'];
    meta: ClientMeta;
    write: (tx: DrizzleTx, games: { id: string; providerId: string }[]) => Promise<T>;
  },
) {
  const gameIds = [...new Set(input.gameIds ?? [])].sort();
  const providerIds = [...new Set(input.providerIds ?? [])].sort();

  const outcome = await deps.drizzle.db.transaction((tx) =>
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
        await deps.audit.recordInTransaction(tx, {
          actorId,
          actorType: 'admin',
          action: 'compliance.game-geo-rules.bulk_updated',
          resourceType: 'game-geo-rule',
          resourceId: null,
          before:
            operation === 'unrestrict'
              ? {
                  removedRules: result.rules.map(({ id, gameId, reason, source }) => ({
                    ruleId: id,
                    gameId,
                    reason,
                    source,
                  })),
                }
              : result.takenOverRules?.length
                ? { takenOverRules: result.takenOverRules }
                : null,
          after: {
            operation,
            countryCode: input.countryCode,
            reason: input.reason,
            changedGameIds: result.rules.map((rule) => rule.gameId),
            target: { gameIds, providerIds },
            notFound,
          },
          ...meta,
        });
      }
      return { ...result, matchedCount: games.length, notFound };
    }),
  );

  if (outcome.rules.length > 0) {
    deps.events.emit('compliance.game-geo-rules.bulk_updated', {
      operation,
      countryCode: input.countryCode,
      reason: input.reason,
      changedGameIds: outcome.rules.map((rule) => rule.gameId),
      target: { gameIds, providerIds },
      notFound: outcome.notFound,
      actorId,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }
  return outcome;
}
