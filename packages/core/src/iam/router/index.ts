import type { AdminGuard } from '@openora/core/server';
import type { IamDeps } from '../service/shared/deps.js';
import type { McpTokenDeps } from '../service/mcp-token/mcp-token-deps.js';
import { implementIam } from './shared.js';
import { roleRouter } from './role.router.js';
import { assignmentRouter } from './assignment.router.js';
import { invitationRouter } from './invitation.router.js';
import { permissionRouter } from './permission.router.js';
import { mcpTokenRouter } from './mcp-token.router.js';

export function createIamRouter(svc: IamDeps, adminGuard: AdminGuard, mcpTokens: McpTokenDeps) {
  const os = implementIam();
  const deps = { svc, mcpTokens };

  return os.router({
    ...roleRouter(os, deps, adminGuard),
    ...assignmentRouter(os, deps, adminGuard),
    ...invitationRouter(os, deps, adminGuard),
    ...permissionRouter(os, deps, adminGuard),
    mcpTokens: mcpTokenRouter(os, deps, adminGuard),
  });
}
