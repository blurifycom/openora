import {
  isNotNull,
  and,
  isNull,
  lte,
  gt,
  type SQL,
  sql,
  eq,
  or,
  ilike,
  desc,
  count,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { SortOrder, User } from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import { likeContains, pageToOffset } from '@openora/core/server';
import type {
  McpTokenStatus,
  McpTokenPolicy,
  ListMyMcpTokensInput,
  ListMcpTokensInput,
} from '../../contract/mcp-token.js';
import { mcpToken } from '../../schema/index.js';
import type { McpTokenDeps } from './mcp-token-deps.js';
import { toMcpTokenDto } from './mcp-token.mappers.js';

const SORT_COLUMNS = {
  createdAt: mcpToken.createdAt,
  expiresAt: mcpToken.expiresAt,
  lastUsedAt: mcpToken.lastUsedAt,
  callCount: mcpToken.callCount,
} as const;

export const STATUS_FILTERS = {
  revoked: () => isNotNull(mcpToken.revokedAt),
  expired: (now: Date) => and(isNull(mcpToken.revokedAt), lte(mcpToken.expiresAt, now)),
  active: (now: Date) => and(isNull(mcpToken.revokedAt), gt(mcpToken.expiresAt, now)),
} satisfies Record<McpTokenStatus, (now: Date) => SQL | undefined>;

function nullsLast(column: AnyPgColumn, order: SortOrder) {
  return order === 'asc' ? sql`${column} asc nulls last` : sql`${column} desc nulls last`;
}

export function readMcpTokenPolicy(deps: McpTokenDeps): McpTokenPolicy {
  return { enabled: deps.config.enabled, ttlDays: { ...deps.config.tokenTtlDays } };
}

export function listMyMcpTokens(
  deps: McpTokenDeps,
  adminUserId: User['id'],
  query: ListMyMcpTokensInput,
) {
  return listMcpTokens(deps, { ...query, adminUserId });
}

export async function listMcpTokens(
  deps: McpTokenDeps,
  { adminUserId, search, status, page, limit, sortBy, sortOrder }: ListMcpTokensInput,
) {
  const now = deps.now();
  const where = and(
    adminUserId ? eq(mcpToken.adminUserId, adminUserId) : undefined,
    status ? STATUS_FILTERS[status](now) : undefined,
    search
      ? or(ilike(mcpToken.label, likeContains(search)), ilike(user.email, likeContains(search)))
      : undefined,
  );
  const db = deps.drizzle.db;
  const [rows, [totals]] = await Promise.all([
    db
      .select({
        token: mcpToken,
        adminEmail: user.email,
        adminName: user.name,
        adminIsActive: user.isActive,
      })
      .from(mcpToken)
      .leftJoin(user, eq(user.id, mcpToken.adminUserId))
      .where(where)
      .orderBy(
        nullsLast(SORT_COLUMNS[sortBy ?? 'createdAt'], sortOrder ?? 'desc'),
        desc(mcpToken.id),
      )
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db
      .select({ n: count() })
      .from(mcpToken)
      .leftJoin(user, eq(user.id, mcpToken.adminUserId))
      .where(where),
  ]);
  return {
    items: rows.map(({ token, adminEmail, adminName, adminIsActive }) => ({
      ...toMcpTokenDto(token, now),
      admin: {
        id: token.adminUserId,
        email: adminEmail,
        name: adminName,
        isActive: adminIsActive,
      },
    })),
    total: Number(totals?.n ?? 0),
    page,
    limit,
  };
}
