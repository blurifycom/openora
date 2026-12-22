import { and, eq, inArray } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLocks } from '@openora/core/server';
import type { DeleteProviderGeoRulesInput } from '../../contract/index.js';
import { providerGeoRule } from '../../schema/index.js';
import { missingCountryCodes, serializeGeoRule } from '../game-geo/serialize-geo-rule.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { providerGeoRuleLockKey } from './provider-geo-rule-lock-key.js';
import { ProviderGeoRuleNotFoundError } from './provider-geo.errors.js';

export async function deleteProviderGeoRules(
  deps: GeoDeps,
  input: DeleteProviderGeoRulesInput,
  actorId: User['id'],
  meta: ClientMeta,
) {
  const countryCodes = [...new Set(input.countryCodes)].toSorted();
  const deleted = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLocks(
      tx,
      countryCodes.map((countryCode) => providerGeoRuleLockKey(input.providerId, countryCode)),
      async () => {
        const rows = await tx
          .delete(providerGeoRule)
          .where(
            and(
              eq(providerGeoRule.providerId, input.providerId),
              inArray(providerGeoRule.countryCode, countryCodes),
            ),
          )
          .returning();
        const missing = missingCountryCodes(countryCodes, rows);
        if (missing.length > 0) {
          throw new ProviderGeoRuleNotFoundError(`${input.providerId}:${missing.join(',')}`);
        }
        const removed = rows
          .map(serializeGeoRule)
          .toSorted((a, b) => a.countryCode.localeCompare(b.countryCode));
        for (const before of removed) {
          await deps.events.emitInTransaction(tx, 'compliance.provider-geo-rule.deleted', {
            ruleId: before.id,
            providerId: before.providerId,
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
      },
    ),
  );

  return deleted;
}
