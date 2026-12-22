import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { AdminCaller, DrizzleTx } from '@openora/core/server';
import type { SportsbookRestriction } from '../../contract/index.js';
import { sportsbookPlayerRestriction } from '../../schema/index.js';
import { revokeLiveSessions } from '../session/revoke-live-sessions.js';
import { revokeAtProvider } from '../session/revoke-at-provider.js';
import { assertSportsbookPlayer } from '../shared/assert-sportsbook-player.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { changed } from './changed.js';
import { toRestriction } from './restriction.mappers.js';
import type { RestrictionDeps, RestrictionRow } from './restriction.types.js';

export async function changeRestriction(
  deps: RestrictionDeps,
  { userId, changeReason, actor }: { userId: User['id']; changeReason: string; actor: AdminCaller },
  apply: (
    tx: DrizzleTx,
    current: RestrictionRow | undefined,
  ) => Promise<RestrictionRow | undefined>,
): Promise<SportsbookRestriction> {
  await assertSportsbookPlayer(deps.identity, userId);
  const { after, revoked } = await deps.drizzle.db.transaction(async (tx) => {
    await sportsbookLocks.lockPlayer(tx, userId);
    const [current] = await tx
      .select()
      .from(sportsbookPlayerRestriction)
      .where(eq(sportsbookPlayerRestriction.userId, userId));
    const next = toRestriction(userId, await apply(tx, current));
    const revokedIds = next.restricted ? await revokeLiveSessions(tx, userId) : [];
    const prior = toRestriction(userId, current);
    if (!changed(prior, next)) {
      return { after: next, revoked: revokedIds };
    }
    await deps.audit.recordInTransaction(tx, {
      actorId: actor.userId,
      actorType: 'admin',
      action: 'sportsbook.restriction.changed',
      resourceType: 'sportsbook_player_restriction',
      resourceId: userId,
      before: prior,
      after: { ...next, changeReason, revokedSessions: revokedIds.length },
      ip: actor.ip,
      userAgent: actor.userAgent,
    });
    await deps.events.emitInTransaction(tx, 'sportsbook.restriction.changed', {
      userId,
      restricted: next.restricted,
      reason: next.reason,
      actorId: actor.userId,
      ip: actor.ip,
      userAgent: actor.userAgent,
      auditRecorded: true,
    });
    return { after: next, revoked: revokedIds };
  });

  await revokeAtProvider(deps.sessions, userId, revoked);
  return after;
}
