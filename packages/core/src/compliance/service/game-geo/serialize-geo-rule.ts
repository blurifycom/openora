import { serializeRow } from '@openora/core/server';

export function missingCountryCodes(requested: string[], rows: { countryCode: string }[]) {
  const found = new Set(rows.map((row) => row.countryCode));
  return requested.filter((countryCode) => !found.has(countryCode));
}

export function serializeGeoRule<Rule extends { createdAt: Date; updatedAt: Date }>(rule: Rule) {
  return serializeRow(rule, { dateFields: ['createdAt', 'updatedAt'] });
}

export function pairGeoRuleChanges<
  Rule extends { countryCode: string; createdAt: Date; updatedAt: Date },
>(before: Rule[], after: Rule[]) {
  const beforeByCountry = new Map(before.map((row) => [row.countryCode, serializeGeoRule(row)]));
  return after
    .map((row) => ({
      before: beforeByCountry.get(row.countryCode) ?? null,
      after: serializeGeoRule(row),
    }))
    .toSorted((a, b) => a.after.countryCode.localeCompare(b.after.countryCode));
}
