import { inArray, sql, and, eq, type SQL, gt, isNull } from 'drizzle-orm';
import type {
  User,
  ClientMeta,
  McpTokenRevocation,
  McpTokenRevokeReason,
} from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { type McpToken, mcpToken } from '../../schema/index.js';
import type { McpTokenDeps } from './mcp-token-deps.js';
import { McpTokenNotFoundError } from './mcp-token.errors.js';
import { toMcpTokenDto, auditClientMeta } from './mcp-token.mappers.js';

type RevocationActor = { actorId: User['id'] | null } & Partial<ClientMeta>;

type UsersRevocation = Omit<Parameters<McpTokenRevocation['revokeAllForUser']>[0], 'userId'> & {
  userIds: readonly User['id'][];
};

export function revokeMyMcpToken(
  deps: McpTokenDeps,
  adminUserId: User['id'],
  tokenId: McpToken['id'],
  meta: ClientMeta,
) {
  return revokeOneMcpToken(
    deps,
    { tokenId, ownerId: adminUserId },
    { ...meta, actorId: adminUserId },
  );
}

export function revokeMcpToken(
  deps: McpTokenDeps,
  tokenId: McpToken['id'],
  actorId: User['id'],
  meta: ClientMeta,
) {
  return revokeOneMcpToken(deps, { tokenId }, { ...meta, actorId });
}

export function revokeAllMcpTokens(deps: McpTokenDeps, actorId: User['id'], meta: ClientMeta) {
  return revokeActiveMcpTokens(deps, {
    scope: undefined,
    reason: 'revoked_all',
    actor: { ...meta, actorId },
  });
}

export function revokeAllMcpTokensForUser(
  deps: McpTokenDeps,
  { userId, ...revocation }: Parameters<McpTokenRevocation['revokeAllForUser']>[0],
  tx?: DrizzleTx,
) {
  return revokeMcpTokensForUsers(deps, { ...revocation, userIds: [userId] }, tx);
}

export async function revokeMcpTokensForUsers(
  deps: McpTokenDeps,
  { userIds, reason, ...actor }: UsersRevocation,
  tx?: DrizzleTx,
) {
  if (userIds.length === 0) {
    return { revoked: 0 };
  }
  return revokeActiveMcpTokens(
    deps,
    { scope: inArray(mcpToken.adminUserId, [...userIds]), reason, actor },
    tx,
  );
}

export async function lockMcpTokensForRevocation(tx: DrizzleTx) {
  await tx.execute(sql`LOCK TABLE ${mcpToken} IN SHARE ROW EXCLUSIVE MODE`);
}

async function revokeOneMcpToken(
  deps: McpTokenDeps,
  { tokenId, ownerId }: { tokenId: McpToken['id']; ownerId?: User['id'] },
  actor: RevocationActor,
) {
  const scope = and(
    eq(mcpToken.id, tokenId),
    ownerId ? eq(mcpToken.adminUserId, ownerId) : undefined,
  );
  const now = deps.now();
  const row = await deps.drizzle.db.transaction(async (tx) => {
    const [revoked] = await markMcpTokensRevoked(deps, tx, { scope, reason: 'manual', actor, now });
    if (revoked) {
      return revoked;
    }
    return findOneOrThrow(
      await tx.select().from(mcpToken).where(scope),
      new McpTokenNotFoundError(tokenId),
    );
  });
  return toMcpTokenDto(row, now);
}

async function revokeActiveMcpTokens(
  deps: McpTokenDeps,
  {
    scope,
    reason,
    actor,
  }: { scope: SQL | undefined; reason: McpTokenRevokeReason; actor: RevocationActor },
  tx?: DrizzleTx,
) {
  const now = deps.now();
  const revoke = async (inTx: DrizzleTx) => {
    await lockMcpTokensForRevocation(inTx);
    return markMcpTokensRevoked(deps, inTx, {
      scope: and(scope, gt(mcpToken.expiresAt, now)),
      reason,
      actor,
      now,
    });
  };
  const revoked = tx ? await revoke(tx) : await deps.drizzle.db.transaction(revoke);
  return { revoked: revoked.length };
}

async function markMcpTokensRevoked(
  deps: McpTokenDeps,
  tx: DrizzleTx,
  {
    scope,
    reason,
    actor,
    now,
  }: { scope: SQL | undefined; reason: McpTokenRevokeReason; actor: RevocationActor; now: Date },
) {
  const revoked = await tx
    .update(mcpToken)
    .set({ revokedAt: now, revokedBy: actor.actorId, revokeReason: reason })
    .where(and(scope, isNull(mcpToken.revokedAt)))
    .returning();
  const actorType = actor.actorId ? 'admin' : 'system';
  await deps.audit.recordManyInTransaction(
    tx,
    revoked.map((row) => ({
      ...auditClientMeta(actor),
      actorId: actor.actorId,
      actorType,
      action: 'iam.mcp_token.revoked',
      resourceType: 'mcp-token',
      resourceId: row.id,
      before: { revokedAt: null },
      after: {
        adminUserId: row.adminUserId,
        label: row.label,
        tokenPrefix: row.tokenPrefix,
        reason,
      },
    })),
  );
  return revoked;
}
