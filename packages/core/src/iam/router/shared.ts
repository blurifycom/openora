import { implement } from '@orpc/server';
import type { OssContext } from '@openora/core/server';
import { RoleNotFoundError, NotSuperAdminError } from '../service/shared/shared.errors.js';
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
import { iamContract } from '../contract/index.js';
import type { IamDeps } from '../service/shared/deps.js';
import type { McpTokenDeps } from '../service/mcp-token/mcp-token-deps.js';

export type IamRouterDeps = { svc: IamDeps; mcpTokens: McpTokenDeps };

export const implementIam = () => implement(iamContract).$context<OssContext>();

export type IamRouterOs = ReturnType<typeof implementIam>;

export const adminMgmtErrors = {
  NOT_FOUND: [RoleNotFoundError, AdminUserNotFoundError],
  BAD_REQUEST: [InvalidGrantError, NotAnAdminUserError],
  FORBIDDEN: [NotSuperAdminError, GrantEscalationError],
  CONFLICT: [ProtectedRoleError, LastSuperAdminError],
};
