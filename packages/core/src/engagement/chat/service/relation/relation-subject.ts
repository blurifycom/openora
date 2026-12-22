import type { ClientMeta } from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import type { ChatDeps } from '../shared/deps.js';

export async function relationSubject(
  deps: ChatDeps,
  actorId: User['id'],
  subjectId: User['id'],
  meta?: ClientMeta,
) {
  const [actorPlayerId, playerId] = await Promise.all([
    deps.identityReader.getPlayerIdByUserIdSafe(actorId),
    deps.identityReader.getPlayerIdByUserIdSafe(subjectId),
  ]);
  return { actorPlayerId, playerId, ip: meta?.ip ?? null, userAgent: meta?.userAgent ?? null };
}
