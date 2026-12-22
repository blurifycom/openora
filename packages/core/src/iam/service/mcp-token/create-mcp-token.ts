import { DatabaseError } from 'pg';
import {
  type User,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  HOUR_MS,
  type ClientMeta,
  DAY_MS,
} from '@openora/core/contracts';
import type { Session } from '@openora/core/pam/schema/identity';
import {
  createLogger,
  type NodeHeaders,
  assertRateLimit,
  type DrizzleTx,
  findOneOrThrow,
} from '@openora/core/server';
import type { CreateMcpTokenInput } from '../../contract/mcp-token.js';
import { type McpToken, mcpToken } from '../../schema/index.js';
import { generateMcpToken, hashMcpToken, mcpTokenDisplayPrefix } from '../../shared/mcp-token.js';
import {
  assertReauthenticated,
  assertOwnerMayIssue,
  assertOwnerHoldsMcpAccess,
  assertSessionLive,
} from './assert-reauthenticated.js';
import type { McpTokenDeps, IssuerMeta } from './mcp-token-deps.js';
import {
  McpTokenOwnerIneligibleError,
  McpTokenLimitError,
  McpTokenIssueError,
  McpTransportDisabledError,
  McpTokenTtlError,
  McpTokenNotFoundError,
} from './mcp-token.errors.js';
import { toMcpTokenDto, auditClientMeta } from './mcp-token.mappers.js';
import { lockMcpTokensForRevocation } from './revoke-mcp-token.js';

const logger = createLogger('mcp-token-service');

const ISSUANCE_REFUSALS = [McpTokenOwnerIneligibleError, McpTokenLimitError] as const;

function sqlState(err: unknown) {
  return err instanceof DatabaseError ? err.code : undefined;
}

export function failureSignature(err: unknown) {
  if (!(err instanceof Error)) {
    return { name: typeof err, code: null };
  }
  return { name: err.constructor.name, code: sqlState(err) ?? sqlState(err.cause) ?? null };
}

function sanitizeIssuanceFailure(err: unknown) {
  if (ISSUANCE_REFUSALS.some((refusal) => err instanceof refusal)) {
    return err;
  }
  logger.error(failureSignature(err), 'MCP token issuance failed');
  return new McpTokenIssueError();
}

export async function createMcpToken(
  deps: McpTokenDeps,
  {
    adminUserId,
    sessionId,
    label,
    ttlDays,
    currentPassword,
    totpCode,
    headers,
  }: CreateMcpTokenInput & {
    adminUserId: User['id'];
    sessionId: Session['id'] | null;
    headers: NodeHeaders;
  },
  meta: IssuerMeta,
) {
  if (!deps.config.enabled) {
    throw new McpTransportDisabledError();
  }
  const lifetimeDays = ttlDays ?? deps.config.tokenTtlDays.default;
  if (lifetimeDays > deps.config.tokenTtlDays.max) {
    throw new McpTokenTtlError(deps.config.tokenTtlDays.max);
  }
  await assertRateLimit(
    deps.rateLimiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.MCP_TOKEN_CREATE, adminUserId),
    { limit: deps.config.tokenIssuance.perHour, windowMs: HOUR_MS, onUnavailable: 'deny' },
  );
  await assertReauthenticated(deps, {
    ownerId: adminUserId,
    headers,
    currentPassword,
    totpCode,
    meta,
  });

  const token = generateMcpToken();
  const createdAt = deps.now();
  const created = await deps.drizzle.db
    .transaction(async (tx) => {
      const role = await assertOwnerMayIssue(deps, tx, {
        ownerId: adminUserId,
        meta,
        now: createdAt,
      });
      await lockMcpTokensForRevocation(tx);
      await assertOwnerHoldsMcpAccess(deps, tx, { ownerId: adminUserId, role, meta });
      await assertSessionLive(deps, tx, { ownerId: adminUserId, sessionId, role, meta });
      return insertMcpToken(deps, tx, { adminUserId, label, token, createdAt, lifetimeDays, meta });
    })
    .catch((err: unknown) => {
      throw sanitizeIssuanceFailure(err);
    });
  return { ...toMcpTokenDto(created, createdAt), token };
}

async function insertMcpToken(
  deps: McpTokenDeps,
  tx: DrizzleTx,
  {
    adminUserId,
    label,
    token,
    createdAt,
    lifetimeDays,
    meta,
  }: {
    adminUserId: User['id'];
    label: McpToken['label'];
    token: string;
    createdAt: Date;
    lifetimeDays: number;
    meta: ClientMeta;
  },
) {
  const row = findOneOrThrow(
    await tx
      .insert(mcpToken)
      .values({
        adminUserId,
        label,
        tokenHash: hashMcpToken(token),
        tokenPrefix: mcpTokenDisplayPrefix(token),
        createdAt,
        expiresAt: new Date(createdAt.getTime() + lifetimeDays * DAY_MS),
      })
      .returning(),
    new McpTokenNotFoundError(adminUserId),
  );
  await deps.audit.recordInTransaction(tx, {
    ...auditClientMeta(meta),
    actorId: adminUserId,
    actorType: 'admin',
    action: 'iam.mcp_token.created',
    resourceType: 'mcp-token',
    resourceId: row.id,
    after: {
      adminUserId,
      label: row.label,
      tokenPrefix: row.tokenPrefix,
      expiresAt: row.expiresAt.toISOString(),
      ttlDays: lifetimeDays,
    },
  });
  return row;
}
