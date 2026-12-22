import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { COUNTRY_RULE_CONFLICTS } from '../service/country-rule/country-rule.errors.js';
import { listCountryRules } from '../service/country-rule/list-country-rules.js';
import { listGloballyBlockedCountries } from '../service/country-rule/list-globally-blocked-countries.js';
import { upsertCountryRule } from '../service/country-rule/upsert-country-rule.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

export function countryRuleRouter(
  os: ComplianceOs,
  { geo }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    upsertCountryRule: os.upsertCountryRule
      .use(requireAdmin(adminGuard, 'regulatory-overview', 'manage-country-rules'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ CONFLICT: COUNTRY_RULE_CONFLICTS }, () =>
          upsertCountryRule(geo, input, userId, { ip, userAgent }),
        );
      }),

    listCountryRules: os.listCountryRules
      .use(requireAdmin(adminGuard, 'regulatory-overview', 'view'))
      .handler(() => listCountryRules(geo)),

    getBlockedCountries: os.getBlockedCountries
      .use(requireAdmin(adminGuard, 'compliance', 'view'))
      .handler(async () => ({ countryCodes: await listGloballyBlockedCountries(geo) })),
  };
}
