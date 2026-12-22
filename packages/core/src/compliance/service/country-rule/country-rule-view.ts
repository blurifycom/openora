import { countryRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { effectiveAccessOf } from './effective-access-of.js';

function toCountryRuleView(row: typeof countryRule.$inferSelect, isDeploymentBlocked: boolean) {
  const settings = { ...row, blacklisted: row.action === 'block' };
  return {
    id: row.id,
    countryCode: row.countryCode,
    blacklisted: settings.blacklisted,
    redirectIp: row.redirectIp,
    mirrorUrl: row.mirrorUrl,
    effectiveAccess: effectiveAccessOf(settings, isDeploymentBlocked),
    kycRequired: row.kycRequired,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt?.toISOString() ?? null,
    updatedBy: row.updatedBy,
  };
}

export function countryRuleView(deps: GeoDeps, row: typeof countryRule.$inferSelect) {
  return toCountryRuleView(row, deps.igaming?.blockedCountries.includes(row.countryCode) ?? false);
}
