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
import { type AdminGuard } from '@openora/core/server';
import { STAFF_ALLOWED, getSessionId, mapErrors } from '@openora/core/server';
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
import { type IamRouterOs, type IamRouterDeps } from './shared.js';

export function mcpTokenRouter(
  os: IamRouterOs,
  { mcpTokens }: IamRouterDeps,
  adminGuard: AdminGuard,
) {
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

  return {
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
  };
}
