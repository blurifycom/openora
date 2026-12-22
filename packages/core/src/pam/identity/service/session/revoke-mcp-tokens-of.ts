import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { user } from '../../schema/index.js';
import { sessionsRevoked } from './session.mappers.js';
import type { SessionDeps } from './session.types.js';

export async function revokeMcpTokensOf(
  deps: SessionDeps,
  userId: User['id'],
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const mcpTokens = await mcpTokensOf(deps, userId);
  await mcpTokens?.revokeAllForUser(sessionsRevoked({ userId, actorId, meta }));
}

export async function mcpTokensOf(
  deps: SessionDeps,
  userId: User['id'],
  db: DrizzleDb | DrizzleTx = deps.drizzle.db,
) {
  if (!deps.mcpTokens) {
    return undefined;
  }
  const [account] = await db.select({ role: user.role }).from(user).where(eq(user.id, userId));
  return account?.role === 'player' ? undefined : deps.mcpTokens;
}
