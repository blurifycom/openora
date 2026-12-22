import { type AdminGuard, mapErrors } from '@openora/core/server';
import {
  InvitationNotFoundError,
  InvitationConflictError,
} from '../service/invitation/invitation.errors.js';
import {
  listInvitations,
  inviteAdmin,
  acceptInvitation,
} from '../service/invitation/invite-admin.js';
import { type IamRouterOs, type IamRouterDeps, adminMgmtErrors } from './shared.js';

export function invitationRouter(os: IamRouterOs, { svc }: IamRouterDeps, adminGuard: AdminGuard) {
  return {
    listInvitations: os.listInvitations.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'admin', 'view');
      return listInvitations(svc, input);
    }),

    inviteAdmin: os.inviteAdmin.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'create');
      return mapErrors(adminMgmtErrors, () => inviteAdmin(svc, { ...input, caller }));
    }),

    acceptInvitation: os.acceptInvitation.handler(({ input, context }) => {
      return mapErrors(
        { NOT_FOUND: InvitationNotFoundError, CONFLICT: InvitationConflictError },
        () => acceptInvitation(svc, input, context.clientMeta),
      );
    }),
  };
}
