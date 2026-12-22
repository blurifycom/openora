import { countryRule } from '../../schema/index.js';
import type { CountryRuleSettings } from './denies-access.js';

export const COUNTRY_RULE_FIELDS = [
  'blacklisted',
  'redirectIp',
  'mirrorUrl',
  'kycRequired',
] as const;

export function hasCountryRuleChanges(
  before: typeof countryRule.$inferSelect,
  next: CountryRuleSettings,
) {
  return COUNTRY_RULE_FIELDS.some((field) => countryRuleFieldValue(before, field) !== next[field]);
}

export function countryRuleFieldValue(
  row: typeof countryRule.$inferSelect,
  field: (typeof COUNTRY_RULE_FIELDS)[number],
) {
  return field === 'blacklisted' ? row.action === 'block' : row[field];
}
