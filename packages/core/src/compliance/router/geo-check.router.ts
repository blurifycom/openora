import { assertRateLimit, mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { MINUTE_MS, RATE_LIMIT_KEYS, makeRateLimitKey } from '@openora/core/contracts';
import { addGeoRule } from '../service/geo-check/add-geo-rule.js';
import { listGeoRules } from '../service/geo-check/list-geo-rules.js';
import { visitorGeoCheck } from '../service/geo-check/visitor-geo-check.js';
import { COUNTRY_RULE_CONFLICTS } from '../service/country-rule/country-rule.errors.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

const GEO_CHECK_RATE_LIMIT = { limit: 60, windowMs: MINUTE_MS };

export function geoCheckRouter(
  os: ComplianceOs,
  { geo, limiter }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    geoCheck: os.geoCheck.handler(async ({ context }) => {
      const { ip } = context.clientMeta;
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.GEO_CHECK_IP, ip ?? 'unknown'),
        GEO_CHECK_RATE_LIMIT,
      );
      return visitorGeoCheck(geo, ip ?? '127.0.0.1');
    }),

    addGeoRule: os.addGeoRule
      .use(requireAdmin(adminGuard, 'regulatory-overview', 'manage-country-rules'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ CONFLICT: COUNTRY_RULE_CONFLICTS }, () =>
          addGeoRule(geo, input, userId, { ip, userAgent }),
        );
      }),

    listGeoRules: os.listGeoRules
      .use(requireAdmin(adminGuard, 'regulatory-overview', 'view'))
      .handler(() => listGeoRules(geo)),
  };
}
