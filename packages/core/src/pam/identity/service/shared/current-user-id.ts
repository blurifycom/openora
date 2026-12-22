import type { User } from '@openora/core/contracts';
import type { Session } from '../../schema/index.js';
import type { IdentityDeps } from './deps.js';

export async function currentUserId(deps: IdentityDeps, headers: Headers) {
  return (await currentSession(deps, headers))?.userId ?? null;
}

async function currentSession(
  deps: IdentityDeps,
  headers: Headers,
): Promise<{ userId: User['id']; sessionId?: Session['id'] } | null> {
  const resolved = await deps.auth.api.getSession({ headers });
  const userId = resolved?.user?.id;
  return userId ? { userId, sessionId: resolved?.session?.id } : null;
}
