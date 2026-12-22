import { eq, and, inArray } from 'drizzle-orm';
import { game } from '@openora/core/casino/schema/gaming';
import { type User, type ClientMeta, GEO_RULE_ADMIN_SOURCE } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { UpsertGameGeoRulesInput } from '../../contract/index.js';
import { gameGeoRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { GeoRuleGameNotFoundError } from './game-geo.errors.js';
import { pairGeoRuleChanges } from './serialize-geo-rule.js';
import { withGameGeoRuleLocks } from './with-game-geo-rule-locks.js';

export async function upsertGameGeoRules(
  deps: GeoDeps,
  input: UpsertGameGeoRulesInput,
  actorId: User['id'],
  meta: ClientMeta,
) {
  const countryCodes = [...new Set(input.countryCodes)].toSorted();
  const changes = await deps.drizzle.db.transaction(async (tx) => {
    findOneOrThrow(
      await tx.select({ id: game.id }).from(game).where(eq(game.id, input.gameId)),
      new GeoRuleGameNotFoundError(input.gameId),
    );

    const paired = await withGameGeoRuleLocks(tx, input.gameId, countryCodes, async () => {
      const before = await tx
        .select()
        .from(gameGeoRule)
        .where(
          and(eq(gameGeoRule.gameId, input.gameId), inArray(gameGeoRule.countryCode, countryCodes)),
        );
      const rows = await tx
        .insert(gameGeoRule)
        .values(
          countryCodes.map((countryCode) => ({
            gameId: input.gameId,
            countryCode,
            reason: input.reason,
          })),
        )
        .onConflictDoUpdate({
          target: [gameGeoRule.gameId, gameGeoRule.countryCode],
          set: { reason: input.reason, source: GEO_RULE_ADMIN_SOURCE, updatedAt: new Date() },
        })
        .returning();
      return pairGeoRuleChanges(before, rows);
    });
    for (const { before, after } of paired) {
      await deps.events.emitInTransaction(tx, 'compliance.game-geo-rule.upserted', {
        ruleId: after.id,
        gameId: input.gameId,
        countryCode: after.countryCode,
        reason: input.reason,
        before,
        after,
        actorId,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    }
    return paired;
  });

  return changes.map(({ after }) => after);
}
