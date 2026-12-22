export { type IamDeps } from './service/shared/deps.js';
export {
  createDbAdminPermissionResolver,
  type DbAdminPermissionResolver,
} from './service/permission/db-admin-permission-resolver.js';
export { RoleNotFoundError, NotSuperAdminError } from './service/shared/shared.errors.js';
export {
  InvitationNotFoundError,
  InvitationConflictError,
} from './service/invitation/invitation.errors.js';
export { InvalidGrantError, GrantEscalationError } from './service/permission/permission.errors.js';
export { ProtectedRoleError } from './service/role/role.errors.js';
export {
  LastSuperAdminError,
  AdminUserNotFoundError,
  NotAnAdminUserError,
} from './service/assignment/assignment.errors.js';
export { createMcpTokenDeps, type McpTokenDeps } from './service/mcp-token/mcp-token-deps.js';
export {
  McpTokenIssueError,
  McpTokenLimitError,
  McpTokenNotFoundError,
  McpTokenOwnerIneligibleError,
  McpTokenTtlError,
  McpTransportDisabledError,
} from './service/mcp-token/mcp-token.errors.js';
export { createIamRouter } from './router/index.js';
export { default } from './plugin.js';
