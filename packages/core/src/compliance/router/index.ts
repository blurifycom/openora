import type { AdminGuard } from '@openora/core/server';
import { countryRuleRouter } from './country-rule.router.js';
import { gameGeoRouter } from './game-geo.router.js';
import { geoCheckRouter } from './geo-check.router.js';
import { kycRouter } from './kyc.router.js';
import { kycConfigRouter } from './kyc-config.router.js';
import { kycStaffRouter } from './kyc-staff.router.js';
import { providerGeoRouter } from './provider-geo.router.js';
import { rgExclusionRouter } from './rg-exclusion.router.js';
import { rgLimitRouter } from './rg-limit.router.js';
import { rgLimitChangeRouter } from './rg-limit-change.router.js';
import { rgMonitoringRouter } from './rg-monitoring.router.js';
import { rgSelfServiceRouter } from './rg-self-service.router.js';
import { complianceImplementer, type ComplianceRouterDeps } from './shared.js';

export function createComplianceRouter({
  adminGuard,
  ...deps
}: ComplianceRouterDeps & { adminGuard: AdminGuard }) {
  const os = complianceImplementer();

  return os.router({
    ...rgSelfServiceRouter(os, deps, adminGuard),
    ...rgLimitChangeRouter(os, deps),
    ...rgLimitRouter(os, deps, adminGuard),
    ...rgExclusionRouter(os, deps, adminGuard),
    ...rgMonitoringRouter(os, deps, adminGuard),
    ...geoCheckRouter(os, deps, adminGuard),
    ...countryRuleRouter(os, deps, adminGuard),
    ...gameGeoRouter(os, deps, adminGuard),
    ...providerGeoRouter(os, deps, adminGuard),
    ...kycConfigRouter(os, deps, adminGuard),
    ...kycRouter(os, deps, adminGuard),
    ...kycStaffRouter(os, deps, adminGuard),
  });
}
