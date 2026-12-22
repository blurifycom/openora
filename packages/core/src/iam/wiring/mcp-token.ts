import type { McpTokenRevocation } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { McpTokenDeps } from '../service/mcp-token/mcp-token-deps.js';
import { revokeAllMcpTokensForUser } from '../service/mcp-token/revoke-mcp-token.js';

export function mcpTokenRevocationPort(deps: McpTokenDeps): McpTokenRevocation {
  return {
    revokeAllForUser: (input, tx) =>
      revokeAllMcpTokensForUser(deps, input, tx as DrizzleTx | undefined),
  };
}
