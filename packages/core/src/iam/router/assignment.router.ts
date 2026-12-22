import { type AdminGuard, mapErrors } from '@openora/core/server';
import {
  assignRole,
  unassignRole,
  listAssignments,
  forceLogout,
} from '../service/assignment/assign-role.js';
import { type IamRouterOs, type IamRouterDeps, adminMgmtErrors } from './shared.js';

export function assignmentRouter(os: IamRouterOs, { svc }: IamRouterDeps, adminGuard: AdminGuard) {
  return {
    assignRole: os.assignRole.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'update');
      return mapErrors(adminMgmtErrors, () => assignRole(svc, { ...input, caller }));
    }),

    unassignRole: os.unassignRole.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'update');
      return mapErrors(adminMgmtErrors, () => unassignRole(svc, { ...input, caller }));
    }),

    listAssignments: os.listAssignments.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'admin', 'view');
      return listAssignments(svc, input);
    }),

    forceLogout: os.forceLogout.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'delete');
      return mapErrors(adminMgmtErrors, () => forceLogout(svc, { userId: input.userId, caller }));
    }),
  };
}
