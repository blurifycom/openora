import { type User, PROJECTION_REPAIR_REQUEST_MAX_USERS } from '@openora/core/contracts';
import { chunk, mapConcurrent, type DrizzleDb, type EventBus } from '@openora/core/server';
import { log } from './republish-play-eligibility.js';

export async function requestPlayEligibilityRepair(
  db: Pick<DrizzleDb, 'transaction'>,
  events: Pick<EventBus, 'emitInTransaction'>,
  userIds: readonly User['id'][],
): Promise<User['id'][]> {
  const batches = chunk(userIds, PROJECTION_REPAIR_REQUEST_MAX_USERS);
  const failed = await mapConcurrent(batches, 1, async (batch) => {
    try {
      await db.transaction((tx) =>
        events.emitInTransaction(tx, 'identity.play_eligibility.repair_requested', {
          userIds: batch,
        }),
      );
      return [];
    } catch (err) {
      log.error(
        { err, players: batch.length },
        'identity: requesting a play eligibility repair failed',
      );
      return batch;
    }
  });
  return failed.flat();
}
