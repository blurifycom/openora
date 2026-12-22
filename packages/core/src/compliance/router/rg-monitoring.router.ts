import { requireAdmin, type AdminGuard } from '@openora/core/server';
import { listRgFlags } from '../service/rg-monitoring/list-rg-flags.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

export function rgMonitoringRouter(
  os: ComplianceOs,
  { rgMonitoring }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    listRgFlags: os.listRgFlags
      .use(requireAdmin(adminGuard, 'compliance', 'view'))
      .handler(({ input }) => listRgFlags(rgMonitoring, input)),
  };
}
