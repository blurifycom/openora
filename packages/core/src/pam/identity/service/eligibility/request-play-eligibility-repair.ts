import { type User, PROJECTION_REPAIR_REQUEST_MAX_USERS } from '@openora/core/contracts';
import type { DrizzleDb, EventBus } from '@openora/core/server';
import { log } from './republish-play-eligibility.js';

export async function requestPlayEligibilityRepair(
  db: Pick<DrizzleDb, 'transaction'>,
  events: Pick<EventBus, 'emitInTransaction'>,
  userIds: readonly User['id'][],
): Promise<User['id'][]> {
  const failed: User['id'][] = [];
  for (let from = 0; from < userIds.length; from += PROJECTION_REPAIR_REQUEST_MAX_USERS) {
    const batch = userIds.slice(from, from + PROJECTION_REPAIR_REQUEST_MAX_USERS);
    try {
      await db.transaction((tx) =>
        events.emitInTransaction(tx, 'identity.play_eligibility.repair_requested', {
          userIds: batch,
        }),
      );
    } catch (err) {
      log.error(
        { err, players: batch.length },
        'identity: requesting a play eligibility repair failed',
      );
      failed.push(...batch);
    }
  }
  return failed;
}
