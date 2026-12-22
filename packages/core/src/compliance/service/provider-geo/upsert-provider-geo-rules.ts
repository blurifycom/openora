import { eq, and, inArray } from 'drizzle-orm';
import { gameProvider } from '@openora/core/casino/schema/gaming';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, withAdvisoryXactLocks } from '@openora/core/server';
import type { UpsertProviderGeoRulesInput } from '../../contract/index.js';
import { providerGeoRule } from '../../schema/index.js';
import { pairGeoRuleChanges } from '../game-geo/serialize-geo-rule.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { providerGeoRuleLockKey } from './provider-geo-rule-lock-key.js';
import { GeoRuleProviderNotFoundError } from './provider-geo.errors.js';

export async function upsertProviderGeoRules(
  deps: GeoDeps,
  input: UpsertProviderGeoRulesInput,
  actorId: User['id'],
  meta: ClientMeta,
) {
  const countryCodes = [...new Set(input.countryCodes)].toSorted();
  const changes = await deps.drizzle.db.transaction(async (tx) => {
    findOneOrThrow(
      await tx
        .select({ id: gameProvider.id })
        .from(gameProvider)
        .where(eq(gameProvider.id, input.providerId)),
      new GeoRuleProviderNotFoundError(input.providerId),
    );

    const paired = await withAdvisoryXactLocks(
      tx,
      countryCodes.map((countryCode) => providerGeoRuleLockKey(input.providerId, countryCode)),
      async () => {
        const before = await tx
          .select()
          .from(providerGeoRule)
          .where(
            and(
              eq(providerGeoRule.providerId, input.providerId),
              inArray(providerGeoRule.countryCode, countryCodes),
            ),
          );
        const rows = await tx
          .insert(providerGeoRule)
          .values(
            countryCodes.map((countryCode) => ({
              providerId: input.providerId,
              countryCode,
              reason: input.reason,
            })),
          )
          .onConflictDoUpdate({
            target: [providerGeoRule.providerId, providerGeoRule.countryCode],
            set: { reason: input.reason, updatedAt: new Date() },
          })
          .returning();
        return pairGeoRuleChanges(before, rows);
      },
    );
    for (const { before, after } of paired) {
      await deps.events.emitInTransaction(tx, 'compliance.provider-geo-rule.upserted', {
        ruleId: after.id,
        providerId: input.providerId,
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
