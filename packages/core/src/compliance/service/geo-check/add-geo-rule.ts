import { eq } from 'drizzle-orm';
import type { User, ClientMeta, GeoRuleAction } from '@openora/core/contracts';
import type { AddGeoRuleInput } from '../../contract/index.js';
import { countryRule } from '../../schema/index.js';
import { applyCountryRule } from '../country-rule/upsert-country-rule.js';
import type { GeoDeps } from '../shared/geo-deps.js';

export function addGeoRule(
  deps: GeoDeps,
  input: AddGeoRuleInput,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  return deps.drizzle.db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(countryRule)
      .where(eq(countryRule.countryCode, input.countryCode));
    const blacklisted = input.action === 'block';
    const rule = await applyCountryRule(deps, tx, {
      input: {
        countryCode: input.countryCode,
        blacklisted,
        redirectIp: existing?.redirectIp ?? false,
        ...(blacklisted ? { mirrorUrl: null } : {}),
        kycRequired: existing?.kycRequired ?? true,
        expectedUpdatedAt: existing?.updatedAt?.toISOString() ?? null,
        confirm: input.confirm ?? true,
      },
      actorId,
      meta,
    });

    if ((existing?.action === 'block') !== blacklisted) {
      await deps.events.emitInTransaction(tx, 'compliance.geo-rule.added', {
        countryCode: input.countryCode,
        action: input.action,
        actorId,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
    }
    return {
      id: rule.id,
      countryCode: rule.countryCode,
      action: (rule.blacklisted ? 'block' : 'allow') as GeoRuleAction,
      createdAt: rule.createdAt,
    };
  });
}
