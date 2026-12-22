import type { User, ClientMeta } from '@openora/core/contracts';
import { signInsEnded } from './end-sign-in.js';
import { expireActiveSessions } from './revoke-all-sessions.js';
import { mcpTokensOf } from './revoke-mcp-tokens-of.js';
import { sessionsRevoked } from './session.mappers.js';
import type { SessionDeps } from './session.types.js';

export async function endSessionsAfterPasswordReset(
  deps: SessionDeps,
  userId: User['id'],
  meta?: ClientMeta,
) {
  const mcpTokens = await mcpTokensOf(deps, userId);
  const revocation = sessionsRevoked({ userId, actorId: userId, meta });
  let ended = 0;
  let failure: unknown = null;
  try {
    ended = await deps.drizzle.db.transaction(async (tx) => {
      const count = await expireActiveSessions(tx, userId);
      await mcpTokens?.revokeAllForUser(revocation, tx);
      await signInsEnded(deps, tx, userId);
      return count;
    });
  } catch (err) {
    try {
      ended = await expireActiveSessions(deps.drizzle.db, userId);
    } catch (fallbackErr) {
      throw new AggregateError([err, fallbackErr], 'Password reset could not end the sessions.');
    }
    const retries = await Promise.allSettled([
      mcpTokens?.revokeAllForUser(revocation),
      deps.drizzle.db.transaction((tx) => signInsEnded(deps, tx, userId)),
    ]);
    const retryErrors = retries.flatMap((retry) =>
      retry.status === 'rejected' ? [retry.reason] : [],
    );
    if (retryErrors.length > 0) {
      failure = new AggregateError(
        [err, ...retryErrors],
        'Password reset could not revoke the MCP tokens or stop the session limit clock.',
      );
    }
  }
  if (ended > 0) {
    deps.events.emit('identity.sessions.revoked_all', {
      userId,
      playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
      actorId: userId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
  }
  if (failure !== null) {
    throw failure;
  }
}
