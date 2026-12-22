import { and, eq, or, isNull } from 'drizzle-orm';
import type { UpsertCountryRuleInput } from '../../contract/index.js';
import { countryRule } from '../../schema/index.js';

export type CountryRuleSettings = Pick<
  UpsertCountryRuleInput,
  'blacklisted' | 'redirectIp' | 'kycRequired'
> & {
  mirrorUrl: string | null;
};

export function mirrorTargetOf(rule: { redirectIp: boolean; mirrorUrl: string | null }) {
  return rule.redirectIp && rule.mirrorUrl ? rule.mirrorUrl : null;
}

export function deniesAccess(rule: {
  blacklisted: boolean;
  redirectIp: boolean;
  mirrorUrl: string | null;
}) {
  return rule.blacklisted && mirrorTargetOf(rule) === null;
}

export const countryRuleDeniesAccess = and(
  eq(countryRule.action, 'block'),
  or(
    eq(countryRule.redirectIp, false),
    isNull(countryRule.mirrorUrl),
    eq(countryRule.mirrorUrl, ''),
  ),
);
