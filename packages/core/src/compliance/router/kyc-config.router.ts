import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { getGlobalKycConfig } from '../service/kyc-config/get-global-kyc-config.js';
import { GlobalKycConfigVersionConflictError } from '../service/kyc-config/kyc-config.errors.js';
import { setGlobalKycConfig } from '../service/kyc-config/set-global-kyc-config.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

export function kycConfigRouter(
  os: ComplianceOs,
  { geo }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    getGlobalKycConfig: os.getGlobalKycConfig
      .use(requireAdmin(adminGuard, 'regulatory-overview', 'view'))
      .handler(() => getGlobalKycConfig(geo)),

    setGlobalKycConfig: os.setGlobalKycConfig
      .use(requireAdmin(adminGuard, 'regulatory-overview', 'manage-global-kyc'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ CONFLICT: GlobalKycConfigVersionConflictError }, () =>
          setGlobalKycConfig(geo, input, userId, { ip, userAgent }),
        );
      }),
  };
}
