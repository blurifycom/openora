import { DAY_MS, type CacheAdapter } from '@openora/core/contracts';
import { createLogger } from '@openora/core/server';

const SHADOW_TTL_MS = 7 * DAY_MS;

export function makeCacheShadow<T>(loggerName: string, subject: string) {
  const logger = createLogger(loggerName);
  return {
    async get({ cache }: { cache: CacheAdapter }, key: string): Promise<T | undefined> {
      try {
        return await cache.get<T>(key);
      } catch (err) {
        logger.warn({ key, err }, `${subject} shadow cache read failed`);
        return undefined;
      }
    },
    async set({ cache }: { cache: CacheAdapter }, key: string, value: T): Promise<void> {
      try {
        await cache.set(key, value, { ttlMs: SHADOW_TTL_MS });
      } catch (err) {
        logger.warn({ key, err }, `${subject} shadow cache write failed`);
      }
    },
  };
}
