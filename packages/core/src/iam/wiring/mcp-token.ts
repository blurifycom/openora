import {
  AUDIT_WRITER,
  FRESH_REAUTHENTICATION,
  PLATFORM_CONFIG,
  RATE_LIMITER,
  type McpTokenRevocation,
} from '@openora/core/contracts';
import {
  DRIZZLE,
  EVENT_BUS,
  type DrizzleTx,
  type TypedContainer,
  type CoreTokenCatalog,
} from '@openora/core/server';
import { createMcpTokenDeps, type McpTokenDeps } from '../service/mcp-token/mcp-token-deps.js';
import { revokeMcpTokensForUsers } from '../service/mcp-token/revoke-mcp-token.js';

export function mcpTokenDepsOf(c: TypedContainer<CoreTokenCatalog>) {
  return createMcpTokenDeps({
    drizzle: c.get(DRIZZLE),
    audit: c.get(AUDIT_WRITER),
    events: c.get(EVENT_BUS),
    rateLimiter: c.get(RATE_LIMITER),
    reauthentication: c.get(FRESH_REAUTHENTICATION),
    config: c.get(PLATFORM_CONFIG).agents.mcp,
  });
}

export function mcpTokenRevocationPort(deps: McpTokenDeps): McpTokenRevocation {
  return {
    revokeAllForUser: ({ userId, ...revocation }, tx) =>
      revokeMcpTokensForUsers(
        deps,
        { ...revocation, userIds: [userId] },
        tx as DrizzleTx | undefined,
      ),
  };
}
