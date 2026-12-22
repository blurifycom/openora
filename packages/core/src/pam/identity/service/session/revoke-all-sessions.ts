import { eq, sql, and, gt } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import type { DrizzleTx, DrizzleDb } from '@openora/core/server';
import { session } from '../../schema/index.js';
import { signInsEnded } from './end-sign-in.js';
import { mcpTokensOf } from './revoke-mcp-tokens-of.js';
import { sessionsRevoked } from './session.mappers.js';
import type { SessionDeps } from './session.types.js';

export async function revokeAllSessions(
  deps: SessionDeps,
  userId: User['id'],
  actorId?: User['id'],
  meta?: ClientMeta,
) {
  const mcpTokens = await mcpTokensOf(deps, userId);
  await deps.drizzle.db.transaction(async (tx) => {
    await expireActiveSessions(tx, userId);
    await mcpTokens?.revokeAllForUser(sessionsRevoked({ userId, actorId, meta }), tx);
    await signInsEnded(deps, tx, userId);
  });

  deps.events.emit('identity.sessions.revoked_all', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return { success: true as const };
}

export async function revokeAllSessionsIn(
  deps: SessionDeps,
  tx: DrizzleTx,
  userId: User['id'],
): Promise<void> {
  await expireActiveSessions(tx, userId);
  await signInsEnded(deps, tx, userId);
  await (
    await mcpTokensOf(deps, userId, tx)
  )?.revokeAllForUser(sessionsRevoked({ userId, actorId: undefined, meta: undefined }), tx);
  const [profile] = await tx
    .select({ id: player.id })
    .from(player)
    .where(eq(player.userId, userId))
    .limit(1);
  await deps.events.emitInTransaction(tx, 'identity.sessions.revoked_all', {
    userId,
    playerId: profile?.id ?? null,
    ip: null,
    userAgent: null,
  });
}

export async function expireActiveSessions(
  db: DrizzleDb | DrizzleTx,
  userId: User['id'],
): Promise<number> {
  const ended = await db
    .update(session)
    .set({ expiresAt: sql`now()`, updatedAt: session.updatedAt })
    .where(and(eq(session.userId, userId), gt(session.expiresAt, sql`now()`)))
    .returning({ id: session.id });
  return ended.length;
}
