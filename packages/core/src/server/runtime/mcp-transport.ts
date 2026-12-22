import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { Container, withRequestContext } from '../kernel/index.js';
import {
  AUDIT_WRITER,
  MCP_TOKEN_AUTHENTICATOR,
  RATE_LIMITER,
  type McpKernel,
  PLATFORM_CONFIG,
} from '@openora/core/contracts';
import { ADMIN_GUARD } from '../auth/index.js';
import type { McpHttpTransport } from '../mcp/http-transport.js';
import { payloadTooLarge } from '../mcp/transport-gate.js';
import { type TrustedProxies } from './client-address.js';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import { requestMeta } from './request-meta.js';

const MCP_MAX_BODY_BYTES = 1_048_576;
const MCP_SDK_PACKAGE = '@modelcontextprotocol/sdk';

type MountedMcpTransport = { path: string; transport: McpHttpTransport };

function causeChain(err: unknown) {
  const chain: Error[] = [];
  for (
    let current = err;
    current instanceof Error && !chain.includes(current);
    current = current.cause
  ) {
    chain.push(current);
  }
  return chain;
}

function isMissingMcpSdk(err: unknown) {
  return causeChain(err).some(
    (link) =>
      'code' in link &&
      link.code === 'ERR_MODULE_NOT_FOUND' &&
      link.message.includes(MCP_SDK_PACKAGE),
  );
}

async function importMcpHttpTransport() {
  try {
    return await import('../mcp/http-transport.js');
  } catch (err) {
    if (!isMissingMcpSdk(err)) {
      throw err;
    }
    throw new Error(
      `[create-app] agents.mcp.enabled is on, but ${MCP_SDK_PACKAGE} is not installed. ` +
        `@openora/core declares it as an optional peer dependency: install it, ` +
        `or turn agents.mcp.enabled off.`,
      { cause: err },
    );
  }
}

export async function loadMcpTransport(container: Container<CoreTokenCatalog>, kernel: McpKernel) {
  const config = container.get(PLATFORM_CONFIG).agents.mcp;
  if (!config.enabled) {
    return null;
  }
  const missing = [
    {
      name: 'MCP_TOKEN_AUTHENTICATOR',
      bound: container.has(MCP_TOKEN_AUTHENTICATOR),
      fix: 'load the iam module, which binds it',
    },
    {
      name: 'AUDIT_WRITER',
      bound: container.has(AUDIT_WRITER),
      fix: 'load the audit module - the kernel refuses every call it cannot audit',
    },
  ].filter((seam) => !seam.bound);
  if (missing.length > 0) {
    throw new Error(
      '[create-app] agents.mcp.enabled is on, but the MCP transport has no binding for:\n' +
        missing.map((seam) => `  - ${seam.name}: ${seam.fix}`).join('\n') +
        '\nBind them, or turn agents.mcp.enabled off.',
    );
  }
  const { createMcpHttpTransport } = await importMcpHttpTransport();
  return {
    path: config.path,
    transport: createMcpHttpTransport({
      kernel,
      authenticator: container.get(MCP_TOKEN_AUTHENTICATOR),
      adminGuard: container.get(ADMIN_GUARD),
      rateLimiter: container.get(RATE_LIMITER),
      audit: container.get(AUDIT_WRITER),
      config,
    }),
  };
}

export function mountMcpTransport(
  app: Hono,
  { path, transport }: MountedMcpTransport,
  trustedProxies: TrustedProxies,
) {
  const limitBody = bodyLimit({ maxSize: MCP_MAX_BODY_BYTES, onError: () => payloadTooLarge() });
  app.all(path, async (c, next) => {
    if (!transport.servesHost(new URL(c.req.url).hostname)) {
      return next();
    }
    const { clientMeta, traceId } = requestMeta(c, trustedProxies);
    const refused = await limitBody(c, async () => {
      c.res = await withRequestContext({ traceId, clientMeta }, () =>
        transport.handle(c.req.raw, clientMeta),
      );
    });
    return refused ?? c.res;
  });
}
