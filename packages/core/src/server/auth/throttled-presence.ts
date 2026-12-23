import { type Player, MINUTE_MS } from '@openora/core/contracts';
import { createTtlCache } from '../kernel/ttl-cache.js';

const PRESENCE_THROTTLE_MS = MINUTE_MS / 2;
const PRESENCE_MAX_ENTRIES = 10_000;

type RecordPresence = (userId: Player['userId']) => Promise<void>;

export function throttledPresence(record: RecordPresence, now: () => number = Date.now) {
  const recorded = createTtlCache<true, void>({
    ttlMs: PRESENCE_THROTTLE_MS,
    maxEntries: PRESENCE_MAX_ENTRIES,
    now,
  });
  return async (userId: Player['userId']): Promise<void> => {
    if (recorded.get(userId)) {
      return;
    }
    await record(userId);
    recorded.set(userId, true);
  };
}
