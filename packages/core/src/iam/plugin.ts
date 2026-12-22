import {
  optionalPort,
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  parseInternalCallers,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import {
  ADMIN_PERMISSION_RESOLVER,
  ADMIN_PLAYER_ACTIVITY,
  ADMIN_ROLE_ASSIGNMENT_DIRECTORY,
  AUDIT_WRITER,
  FRESH_REAUTHENTICATION,
  IDENTITY_READER,
  MAIL_DISPATCH,
  MCP_TOKEN_AUTHENTICATOR,
  MCP_TOKEN_REVOCATION,
  PLATFORM_CONFIG,
  SESSION_COMMANDS,
  USER_COMMANDS,
  CACHE,
  RATE_LIMITER,
  domainEventSchemas,
} from '@openora/core/contracts';
import { DbAdminPermissionResolver } from './service/permission/db-admin-permission-resolver.js';
import { createMcpTokenDeps } from './service/mcp-token/mcp-token-deps.js';
import { mcpTokenRevocationPort } from './wiring/mcp-token.js';
import { createIamRouter } from './router/index.js';
import { createInternalAdminPermissionsRouter } from './router/internal-admin-permissions.router.js';
import { DrizzleAdminPlayerActivity } from './adapters/admin-player-activity.js';
import { DrizzleAdminRoleAssignmentDirectory } from './adapters/admin-role-assignment-directory.js';
import { DrizzleMcpTokenAuthenticator } from './adapters/mcp-token-authenticator.js';

function makeMcpTokenService(c: TypedContainer<CoreTokenCatalog>) {
  return createMcpTokenDeps({
    drizzle: c.get(DRIZZLE),
    audit: c.get(AUDIT_WRITER),
    events: c.get(EVENT_BUS),
    rateLimiter: c.get(RATE_LIMITER),
    reauthentication: c.get(FRESH_REAUTHENTICATION),
    config: c.get(PLATFORM_CONFIG).agents.mcp,
  });
}

export default {
  id: 'iam',
  dependsOn: ['identity', 'audit'],
  requiresPorts: [MAIL_DISPATCH, FRESH_REAUTHENTICATION],
  register(ctx) {
    let resolverRef: DbAdminPermissionResolver | null = null;
    ctx.provide(ADMIN_PERMISSION_RESOLVER, (c) => {
      resolverRef = new DbAdminPermissionResolver(c.get(DRIZZLE), optionalPort(c, CACHE));
      return resolverRef;
    });

    const adminPermissionCallers = parseInternalCallers(process.env['ADMIN_PERMISSION_CALLERS']);
    ctx.routers.addInternal('iam', (c) =>
      createInternalAdminPermissionsRouter(
        c.get(ADMIN_PERMISSION_RESOLVER),
        adminPermissionCallers,
      ),
    );

    for (const event of ['iam.role.assigned', 'iam.role.revoked'] as const) {
      ctx.events.on(event, (payload) => {
        const parsed = domainEventSchemas[event].safeParse(payload);
        if (!parsed.success || !resolverRef) {
          return;
        }
        return resolverRef.invalidateUser(parsed.data.userId);
      });
    }
    ctx.events.on('iam.role.permissions.changed', (payload) => {
      const parsed = domainEventSchemas['iam.role.permissions.changed'].safeParse(payload);
      if (!parsed.success || !resolverRef) {
        return;
      }
      return resolverRef.invalidateRole(parsed.data.roleId);
    });

    ctx.provide(ADMIN_PLAYER_ACTIVITY, (c) => new DrizzleAdminPlayerActivity(c.get(DRIZZLE)));
    ctx.provide(
      ADMIN_ROLE_ASSIGNMENT_DIRECTORY,
      (c) => new DrizzleAdminRoleAssignmentDirectory(c.get(DRIZZLE)),
    );
    ctx.provide(MCP_TOKEN_AUTHENTICATOR, (c) => new DrizzleMcpTokenAuthenticator(c.get(DRIZZLE)));
    ctx.provide(MCP_TOKEN_REVOCATION, (c) => mcpTokenRevocationPort(makeMcpTokenService(c)));

    ctx.routers.add('iam', (c) => {
      const mcpTokens = makeMcpTokenService(c);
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
