import { eq, count, and, gt, sql } from 'drizzle-orm';
import type { FreshReauthenticationVerdict, User, ClientMeta } from '@openora/core/contracts';
import { user, type Session, session } from '@openora/core/pam/schema/identity';
import type { NodeHeaders, DrizzleTx } from '@openora/core/server';
import { mcpToken } from '../../schema/index.js';
import { usersWithoutMcpAccess } from '../../shared/admin-grants.js';
import { STATUS_FILTERS } from './list-mcp-tokens.js';
import type { McpTokenDeps, IssuerMeta } from './mcp-token-deps.js';
import {
  McpTokenReauthenticationRequiredError,
  McpTokenReauthenticationLockedError,
  McpTokenReauthenticationFailedError,
  McpTokenOwnerIneligibleError,
  McpTokenLimitError,
} from './mcp-token.errors.js';

export function reauthenticationRefusal(
  verdict: Exclude<FreshReauthenticationVerdict, { status: 'ok' }>,
): Error {
  switch (verdict.status) {
    case 'second_factor_required':
      return new McpTokenReauthenticationRequiredError();
    case 'locked':
      return new McpTokenReauthenticationLockedError(verdict.lockedUntil);
    case 'second_factor_invalid':
      return new McpTokenReauthenticationFailedError(verdict.attemptsLeft);
    case 'password_invalid':
      return new McpTokenReauthenticationFailedError();
  }
}

export async function assertReauthenticated(
  deps: McpTokenDeps,
  {
    ownerId,
    headers,
    currentPassword,
    totpCode,
    meta,
  }: {
    ownerId: User['id'];
    headers: NodeHeaders;
    currentPassword: string;
    totpCode: string | undefined;
    meta: IssuerMeta;
  },
) {
  const verdict = await deps.reauthentication.assert({
    userId: ownerId,
    headers,
    currentPassword,
    totpCode,
    meta: { ip: meta.ip, userAgent: meta.userAgent },
  });
  if (verdict.status === 'ok') {
    return;
  }
  emitMcpTokenAccessDenied(deps, ownerId, meta.role, meta);
  throw reauthenticationRefusal(verdict);
}

export async function assertOwnerMayIssue(
  deps: McpTokenDeps,
  tx: DrizzleTx,
  { ownerId, meta, now }: { ownerId: User['id']; meta: ClientMeta; now: Date },
) {
  const [owner] = await tx
    .select({ isActive: user.isActive, role: user.role })
    .from(user)
    .where(eq(user.id, ownerId))
    .for('no key update');
  if (!owner?.isActive || owner.role === 'player') {
    emitMcpTokenAccessDenied(deps, ownerId, owner?.role, meta);
    throw new McpTokenOwnerIneligibleError();
  }
  const [active] = await tx
    .select({ n: count() })
    .from(mcpToken)
    .where(and(eq(mcpToken.adminUserId, ownerId), STATUS_FILTERS.active(now)));
  const { maxActivePerAdmin } = deps.config.tokenIssuance;
  if (Number(active?.n ?? 0) >= maxActivePerAdmin) {
    throw new McpTokenLimitError(maxActivePerAdmin);
  }
  return owner.role;
}

export async function assertOwnerHoldsMcpAccess(
  deps: McpTokenDeps,
  tx: DrizzleTx,
  { ownerId, role, meta }: { ownerId: User['id']; role: string; meta: ClientMeta },
) {
  const [withoutAccess] = await usersWithoutMcpAccess(tx, [ownerId]);
  if (withoutAccess) {
    emitMcpTokenAccessDenied(deps, ownerId, role, meta);
    throw new McpTokenOwnerIneligibleError();
  }
}

export async function assertSessionLive(
  deps: McpTokenDeps,
  tx: DrizzleTx,
  {
    ownerId,
    sessionId,
    role,
    meta,
  }: { ownerId: User['id']; sessionId: Session['id'] | null; role: string; meta: ClientMeta },
) {
  const [live] = sessionId
    ? await tx
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.id, sessionId),
            eq(session.userId, ownerId),
            gt(session.expiresAt, sql`statement_timestamp()`),
          ),
        )
        .limit(1)
    : [];
  if (!live) {
    emitMcpTokenAccessDenied(deps, ownerId, role, meta);
    throw new McpTokenOwnerIneligibleError();
  }
}

function emitMcpTokenAccessDenied(
  deps: McpTokenDeps,
  ownerId: User['id'],
  role: string | undefined,
  meta: ClientMeta,
) {
  deps.events.emit('identity.user.unauthorized_access', {
    userId: ownerId,
    playerId: null,
    resource: 'mcp-access',
    action: 'use',
    ip: meta.ip,
    userAgent: meta.userAgent,
    role,
  });
}
