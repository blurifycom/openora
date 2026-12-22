import { type AdminGuard } from '@openora/core/server';
import { listCatalog } from '../service/permission/list-catalog.js';
import { previewEffectivePermissions } from '../service/permission/preview-effective-permissions.js';
import { reportAccessDenied } from '../service/permission/report-access-denied.js';
import { type IamRouterOs, type IamRouterDeps } from './shared.js';

export function permissionRouter(os: IamRouterOs, { svc }: IamRouterDeps, adminGuard: AdminGuard) {
  return {
    listCatalog: os.listCatalog.handler(async ({ context }) => {
      await adminGuard.assert(context, 'admin', 'view');
      return listCatalog();
    }),

    previewEffectivePermissions: os.previewEffectivePermissions.handler(
      async ({ input, context }) => {
        await adminGuard.assert(context, 'admin', 'view');
        return previewEffectivePermissions(svc, input);
      },
    ),

    getMyPermissions: os.getMyPermissions.handler(async ({ context }) => {
      const caller = await adminGuard.assert(context);
      return previewEffectivePermissions(svc, { userId: caller.userId });
    }),

    reportAccessDenied: os.reportAccessDenied.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context);
      return reportAccessDenied(svc, { ...input, caller });
    }),
  };
}
