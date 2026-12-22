import { type AdminGuard, mapErrors } from '@openora/core/server';
import { RoleNotFoundError } from '../service/shared/shared.errors.js';
import { listRoles, getRole } from '../service/role/list-roles.js';
import { createRole, updateRole, deleteRole } from '../service/role/create-role.js';
import { setRolePermissions } from '../service/role/set-role-permissions.js';
import { type IamRouterOs, type IamRouterDeps, adminMgmtErrors } from './shared.js';

export function roleRouter(os: IamRouterOs, { svc }: IamRouterDeps, adminGuard: AdminGuard) {
  return {
    listRoles: os.listRoles.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'admin', 'view');
      return listRoles(svc, input);
    }),

    getRole: os.getRole.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'admin', 'view');
      return mapErrors({ NOT_FOUND: RoleNotFoundError }, () => getRole(svc, input.roleId));
    }),

    createRole: os.createRole.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'create');
      return mapErrors(adminMgmtErrors, () => createRole(svc, { ...input, caller }));
    }),

    updateRole: os.updateRole.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'update');
      return mapErrors(adminMgmtErrors, () =>
        updateRole(svc, { roleId: input.roleId, name: input.name, caller }),
      );
    }),

    deleteRole: os.deleteRole.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'delete');
      return mapErrors(adminMgmtErrors, () => deleteRole(svc, { roleId: input.roleId, caller }));
    }),

    setRolePermissions: os.setRolePermissions.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'update');
      return mapErrors(adminMgmtErrors, () => setRolePermissions(svc, { ...input, caller }));
    }),
  };
}
