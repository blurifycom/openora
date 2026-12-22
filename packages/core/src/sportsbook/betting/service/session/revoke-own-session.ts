import type { User } from '@openora/core/contracts';
import type { RevokeSportsbookSessionInput } from '../../contract/index.js';
import type { SportsbookSessionRow } from '../../schema/index.js';
import { locks } from '../shared/locks.js';
import { revokeAtProvider } from './revoke-at-provider.js';
import { revokeLiveSessions } from './revoke-live-sessions.js';
import type { SessionDeps } from './session.types.js';

export async function revokeOwnSession(
  deps: SessionDeps,
  userId: User['id'],
  { sessionId }: RevokeSportsbookSessionInput,
): Promise<SportsbookSessionRow['id'][]> {
  const ids = await deps.drizzle.db.transaction(async (tx) => {
    await locks.lockPlayer(tx, userId);
    const revoked = await revokeLiveSessions(tx, userId, sessionId);
    if (revoked.length > 0) {
      await deps.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: 'player',
        action: 'sportsbook.sessions.revoked',
        resourceType: 'sportsbook_session',
        resourceId: userId,
        after: { revokedSessions: revoked, trigger: 'logout' },
      });
    }
    return revoked;
  });
  await revokeAtProvider(deps, userId, ids);
  return ids;
}
