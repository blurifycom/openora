import { getUserId, mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { ActiveExclusionError } from '../service/rg-exclusion/rg-exclusion.errors.js';
import { getMyLimits, getRgSection } from '../service/rg-self-service/get-rg-section.js';
import {
  requestCoolingOff,
  requestSelfExclusion,
} from '../service/rg-self-service/request-self-exclusion.js';
import { RG_SELF_PROTECTION, type ComplianceOs, type ComplianceRouterDeps } from './shared.js';

export function rgSelfServiceRouter(
  os: ComplianceOs,
  { rgSelfService }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    getLimits: os.getLimits.handler(({ context }) =>
      getMyLimits(rgSelfService, getUserId(context, RG_SELF_PROTECTION)),
    ),

    getRgSection: os.getRgSection
      .use(requireAdmin(adminGuard, 'compliance', 'view'))
      .handler(({ input }) => getRgSection(rgSelfService, input.userId)),

    getMyRgSection: os.getMyRgSection.handler(({ context }) =>
      getRgSection(rgSelfService, getUserId(context, RG_SELF_PROTECTION)),
    ),

    requestCoolingOff: os.requestCoolingOff.handler(({ input, context }) =>
      mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        requestCoolingOff(
          rgSelfService,
          getUserId(context, RG_SELF_PROTECTION),
          input,
          context.clientMeta,
        ),
      ),
    ),

    requestSelfExclusion: os.requestSelfExclusion.handler(({ input, context }) =>
      mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        requestSelfExclusion(
          rgSelfService,
          getUserId(context, RG_SELF_PROTECTION),
          input,
          context.clientMeta,
        ),
      ),
    ),
  };
}
