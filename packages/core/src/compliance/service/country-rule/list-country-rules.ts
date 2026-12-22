import { countryRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { countryRuleView } from './country-rule-view.js';

export async function listCountryRules(deps: GeoDeps) {
  const rows = await deps.drizzle.db.select().from(countryRule);
  return rows.map((row) => countryRuleView(deps, row));
}
