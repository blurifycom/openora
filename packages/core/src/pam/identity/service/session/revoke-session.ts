import type { User, ClientMeta } from '@openora/core/contracts';
import { endSignIn } from './end-sign-in.js';
import { SessionNotFoundError } from './session.errors.js';
import type { SessionDeps } from './session.types.js';

export async function revokeSession(
  deps: SessionDeps,
  {
    userId,
    id,
    actorId,
    meta,
  }: {
    userId: User['id'];
    id: string;
    actorId?: User['id'] | undefined;
    meta?: ClientMeta | undefined;
  },
) {
  const updated = await endSignIn(deps, userId, id);

  if (updated.length === 0) {
    throw new SessionNotFoundError(id);
  }

  deps.events.emit('identity.session.revoked', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    sessionId: id,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return { success: true as const };
}
