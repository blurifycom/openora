import { countryRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { countryRuleDeniesAccess } from './denies-access.js';

export async function listGloballyBlockedCountries(deps: GeoDeps): Promise<string[]> {
  const rows = await deps.drizzle.db
    .select({ countryCode: countryRule.countryCode })
    .from(countryRule)
    .where(countryRuleDeniesAccess);
  const blocked = new Set([
    ...(deps.igaming?.blockedCountries ?? []),
    ...rows.map((row) => row.countryCode),
  ]);
  return [...blocked].toSorted();
}
