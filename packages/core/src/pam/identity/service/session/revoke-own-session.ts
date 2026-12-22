import type { User, ClientMeta } from '@openora/core/contracts';
import type { Session } from '../../schema/index.js';
import { revokeSession } from './revoke-session.js';
import { CurrentSessionRevokeError } from './session.errors.js';
import type { SessionDeps } from './session.types.js';

export async function revokeOwnSession(
  deps: SessionDeps,
  userId: User['id'],
  id: Session['id'],
  currentSessionId: Session['id'] | undefined,
  meta?: ClientMeta,
) {
  if (currentSessionId && id === currentSessionId) {
    throw new CurrentSessionRevokeError();
  }
  return revokeSession(deps, userId, id, userId, meta);
}
