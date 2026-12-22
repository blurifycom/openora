import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import {
  ProviderGeoRuleNotFoundError,
  GeoRuleProviderNotFoundError,
} from '../service/provider-geo/provider-geo.errors.js';
import { deleteProviderGeoRules } from '../service/provider-geo/delete-provider-geo-rules.js';
import { listProviderGeoRules } from '../service/provider-geo/list-provider-geo-rules.js';
import { upsertProviderGeoRules } from '../service/provider-geo/upsert-provider-geo-rules.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

export function providerGeoRouter(
  os: ComplianceOs,
  { geo }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    upsertProviderGeoRules: os.upsertProviderGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'manage-geo'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: GeoRuleProviderNotFoundError }, () =>
          upsertProviderGeoRules(geo, input, userId, { ip, userAgent }),
        );
      }),

    deleteProviderGeoRules: os.deleteProviderGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'manage-geo'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: ProviderGeoRuleNotFoundError }, () =>
          deleteProviderGeoRules(geo, input, userId, { ip, userAgent }),
        );
      }),

    listProviderGeoRules: os.listProviderGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'view'))
      .handler(({ input }) => listProviderGeoRules(geo, input)),
  };
}
