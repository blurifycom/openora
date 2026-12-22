import type { GeoRuleAction } from '@openora/core/contracts';
import { countryRule } from '../../schema/index.js';
import { countryRuleView } from '../country-rule/country-rule-view.js';
import type { GeoDeps } from '../shared/geo-deps.js';

function toGeoRuleView(row: typeof countryRule.$inferSelect) {
  return {
    id: row.id,
    countryCode: row.countryCode,
    action: row.action as GeoRuleAction,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listGeoRules(deps: GeoDeps) {
  const rows = await deps.drizzle.db.select().from(countryRule);
  return rows.map((row) => ({
    ...toGeoRuleView(row),
    effectiveAccess: countryRuleView(deps, row).effectiveAccess,
  }));
}
