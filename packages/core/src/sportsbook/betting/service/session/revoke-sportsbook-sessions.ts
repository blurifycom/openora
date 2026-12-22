import { and, eq, isNotNull, isNull, gt } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { SportsbookRgRevokeJob } from '../../contract/index.js';
import { sportsbookSession } from '../../schema/index.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { revokeAtProvider } from './revoke-at-provider.js';
import { revokeLiveSessions } from './revoke-live-sessions.js';
import type { SportsbookSessionDeps } from './session.types.js';

export async function revokeSportsbookSessions(
  deps: SportsbookSessionDeps,
  userId: User['id'],
  trigger: SportsbookRgRevokeJob['trigger'] | 'reconcile',
): Promise<void> {
  await deps.drizzle.db.transaction(async (tx) => {
    await sportsbookLocks.lockPlayer(tx, userId);
    const ids = await revokeLiveSessions(tx, userId);
    if (ids.length > 0) {
      await deps.audit.recordInTransaction(tx, {
        actorId: null,
        actorType: 'system',
        action: 'sportsbook.sessions.revoked',
        resourceType: 'sportsbook_session',
        resourceId: userId,
        after: { revokedSessions: ids, trigger },
      });
    }
  });
  const provider = deps.provider;
  if (!provider?.revokeSession) {
    return;
  }
  const unacknowledged = await deps.drizzle.db
    .select({ id: sportsbookSession.id })
    .from(sportsbookSession)
    .where(
      and(
        eq(sportsbookSession.userId, userId),
        eq(sportsbookSession.provider, provider.name),
        isNotNull(sportsbookSession.revokedAt),
        isNotNull(sportsbookSession.providerOpenedAt),
        isNull(sportsbookSession.providerRevokedAt),
        gt(sportsbookSession.expiresAt, new Date()),
      ),
    );
  const failed = await revokeAtProvider(
    deps,
    userId,
    unacknowledged.map((r) => r.id),
  );
  if (failed.length > 0) {
    throw new Error(`sportsbook: the provider did not revoke ${failed.length} session(s)`);
  }
}
