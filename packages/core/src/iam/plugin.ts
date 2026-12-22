import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  parseInternalCallers,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import {
  ADMIN_PERMISSION_RESOLVER,
  ADMIN_PLAYER_ACTIVITY,
  ADMIN_ROLE_ASSIGNMENT_DIRECTORY,
  FRESH_REAUTHENTICATION,
  IDENTITY_READER,
  MAIL_DISPATCH,
  MCP_TOKEN_AUTHENTICATOR,
  MCP_TOKEN_REVOCATION,
  SESSION_COMMANDS,
  USER_COMMANDS,
  RATE_LIMITER,
} from '@openora/core/contracts';
import { mcpTokenDepsOf, mcpTokenRevocationPort } from './wiring/mcp-token.js';
import { registerPermissionResolver } from './wiring/permission.js';
import { createIamRouter } from './router/index.js';
import { createInternalAdminPermissionsRouter } from './router/internal-admin-permissions.router.js';
import { createDrizzleAdminPlayerActivity } from './adapters/admin-player-activity.js';
import { createDrizzleAdminRoleAssignmentDirectory } from './adapters/admin-role-assignment-directory.js';
import { createDrizzleMcpTokenAuthenticator } from './adapters/mcp-token-authenticator.js';

export default {
  id: 'iam',
  dependsOn: ['identity', 'audit'],
  requiresPorts: [MAIL_DISPATCH, FRESH_REAUTHENTICATION],
  register(ctx) {
    registerPermissionResolver(ctx);

    const adminPermissionCallers = parseInternalCallers(process.env['ADMIN_PERMISSION_CALLERS']);
    ctx.routers.addInternal('iam', (c) =>
      createInternalAdminPermissionsRouter(
        c.get(ADMIN_PERMISSION_RESOLVER),
        adminPermissionCallers,
      ),
    );

    ctx.provide(ADMIN_PLAYER_ACTIVITY, (c) =>
      createDrizzleAdminPlayerActivity({ drizzle: c.get(DRIZZLE) }),
    );
    ctx.provide(ADMIN_ROLE_ASSIGNMENT_DIRECTORY, (c) =>
      createDrizzleAdminRoleAssignmentDirectory({ drizzle: c.get(DRIZZLE) }),
    );
    ctx.provide(MCP_TOKEN_AUTHENTICATOR, (c) =>
      createDrizzleMcpTokenAuthenticator({ drizzle: c.get(DRIZZLE) }),
    );
    ctx.provide(MCP_TOKEN_REVOCATION, (c) => mcpTokenRevocationPort(mcpTokenDepsOf(c)));

    ctx.routers.add('iam', (c) => {
      const mcpTokens = mcpTokenDepsOf(c);
      return createIamRouter(
        {
          drizzle: c.get(DRIZZLE),
          events: c.get(EVENT_BUS),
          mailDispatch: c.get(MAIL_DISPATCH),
          identityReader: c.get(IDENTITY_READER),
          mcpTokens,
          sessionCommands: c.get(SESSION_COMMANDS),
          userCommands: c.get(USER_COMMANDS),
          rateLimiter: c.get(RATE_LIMITER),
        },
        c.get(ADMIN_GUARD),
        mcpTokens,
      );
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
