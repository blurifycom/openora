import { implement } from '@orpc/server';
import {
  AdminGuard,
  STAFF_ALLOWED,
  getSessionId,
  mapErrors,
  type OssContext,
} from '@openora/core/server';
import { iamContract } from '../contract/index.js';
import { RoleNotFoundError, NotSuperAdminError } from '../service/shared/shared.errors.js';
import {
  InvitationNotFoundError,
  InvitationConflictError,
} from '../service/invitation/invitation.errors.js';
import {
  InvalidGrantError,
  GrantEscalationError,
} from '../service/permission/permission.errors.js';
import { ProtectedRoleError } from '../service/role/role.errors.js';
import {
  LastSuperAdminError,
  AdminUserNotFoundError,
  NotAnAdminUserError,
} from '../service/assignment/assignment.errors.js';
import { listCatalog } from '../service/permission/list-catalog.js';
import { listRoles, getRole } from '../service/role/list-roles.js';
import { createRole, updateRole, deleteRole } from '../service/role/create-role.js';
import { setRolePermissions } from '../service/role/set-role-permissions.js';
import {
  assignRole,
  unassignRole,
  listAssignments,
  forceLogout,
} from '../service/assignment/assign-role.js';
import { previewEffectivePermissions } from '../service/permission/preview-effective-permissions.js';
import {
  listInvitations,
  inviteAdmin,
  acceptInvitation,
} from '../service/invitation/invite-admin.js';
import { reportAccessDenied } from '../service/permission/report-access-denied.js';
import { type IamDeps } from '../service/shared/deps.js';
import {
  McpTokenLimitError,
  McpTokenNotFoundError,
  McpTokenOwnerIneligibleError,
  McpTokenReauthenticationFailedError,
  McpTokenReauthenticationLockedError,
  McpTokenReauthenticationRequiredError,
  McpTokenTtlError,
  McpTransportDisabledError,
} from '../service/mcp-token/mcp-token.errors.js';
import { createMcpToken } from '../service/mcp-token/create-mcp-token.js';
import {
  readMcpTokenPolicy,
  listMyMcpTokens,
  listMcpTokens,
} from '../service/mcp-token/list-mcp-tokens.js';
import {
  revokeMyMcpToken,
  revokeMcpToken,
  revokeAllMcpTokens,
} from '../service/mcp-token/revoke-mcp-token.js';
import { type McpTokenDeps } from '../service/mcp-token/mcp-token-deps.js';

export function createIamRouter(svc: IamDeps, adminGuard: AdminGuard, mcpTokens: McpTokenDeps) {
  const os = implement(iamContract).$context<OssContext>();

  const adminMgmtErrors = {
    NOT_FOUND: [RoleNotFoundError, AdminUserNotFoundError],
    BAD_REQUEST: [InvalidGrantError, NotAnAdminUserError],
    FORBIDDEN: [NotSuperAdminError, GrantEscalationError],
    CONFLICT: [ProtectedRoleError, LastSuperAdminError],
  };

  const mcpTokenErrors = {
    NOT_FOUND: McpTokenNotFoundError,
    BAD_REQUEST: McpTokenTtlError,
    UNPROCESSABLE_CONTENT: McpTokenReauthenticationRequiredError,
    FORBIDDEN: [
      McpTokenOwnerIneligibleError,
      McpTokenReauthenticationFailedError,
      McpTokenReauthenticationLockedError,
    ],
    CONFLICT: [McpTransportDisabledError, McpTokenLimitError],
  };

  return os.router({
    listCatalog: os.listCatalog.handler(async ({ context }) => {
      await adminGuard.assert(context, 'admin', 'view');
      return listCatalog();
    }),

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

    previewEffectivePermissions: os.previewEffectivePermissions.handler(
      async ({ input, context }) => {
        await adminGuard.assert(context, 'admin', 'view');
        return previewEffectivePermissions(svc, input);
      },
    ),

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

    forceLogout: os.forceLogout.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'admin', 'delete');
      return mapErrors(adminMgmtErrors, () => forceLogout(svc, { userId: input.userId, caller }));
    }),

    getMyPermissions: os.getMyPermissions.handler(async ({ context }) => {
      const caller = await adminGuard.assert(context);
      return previewEffectivePermissions(svc, { userId: caller.userId });
    }),

    reportAccessDenied: os.reportAccessDenied.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context);
      return reportAccessDenied(svc, { ...input, caller });
    }),

    mcpTokens: {
      create: os.mcpTokens.create.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'mcp-access', 'use');
        const sessionId = getSessionId(context, STAFF_ALLOWED) ?? null;
        return mapErrors(mcpTokenErrors, () =>
          createMcpToken(
            mcpTokens,
            { ...input, adminUserId: caller.userId, sessionId, headers: context.request.headers },
            caller,
          ),
        );
      }),

      policy: os.mcpTokens.policy.handler(async ({ context }) => {
        await adminGuard.assert(context, 'mcp-access', 'use');
        return readMcpTokenPolicy(mcpTokens);
      }),

      listMine: os.mcpTokens.listMine.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'mcp-access', 'use');
        return listMyMcpTokens(mcpTokens, caller.userId, input);
      }),

      revokeMine: os.mcpTokens.revokeMine.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'mcp-access', 'use');
        return mapErrors(mcpTokenErrors, () =>
          revokeMyMcpToken(mcpTokens, caller.userId, input.tokenId, caller),
        );
      }),

      list: os.mcpTokens.list.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'mcp-token', 'view');
        return listMcpTokens(mcpTokens, input);
      }),

      revoke: os.mcpTokens.revoke.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'mcp-token', 'revoke');
        return mapErrors(mcpTokenErrors, () =>
          revokeMcpToken(mcpTokens, input.tokenId, caller.userId, caller),
        );
      }),

      revokeAll: os.mcpTokens.revokeAll.handler(async ({ context }) => {
        const caller = await adminGuard.assert(context, 'mcp-token', 'revoke');
        return revokeAllMcpTokens(mcpTokens, caller.userId, caller);
      }),
    },
  });
}
