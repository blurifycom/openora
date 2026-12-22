import type { User } from '@openora/core/contracts';
import { createLogger, mapConcurrent } from '@openora/core/server';
import { type PlayEligibilityPublisher } from './play-eligibility-publisher.js';

export const log = createLogger('identity:play-eligibility');

export async function republishPlayEligibility(
  publisher: Pick<PlayEligibilityPublisher, 'sync'>,
  userIds: readonly User['id'][],
): Promise<User['id'][]> {
  const failed = await mapConcurrent(userIds, 1, async (userId) => {
    try {
      await publisher.sync(userId);
      return [];
    } catch (err) {
      log.error({ err, userId }, 'identity: re-publishing play eligibility failed');
      return [userId];
    }
  });
  return failed.flat();
}
