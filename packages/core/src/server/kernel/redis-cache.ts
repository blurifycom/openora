import type { CacheAdapter } from '@openora/core/contracts';
import type { RedisClient } from './redis-client.js';

const PREFIX = 'cache:';

async function get<T>(client: RedisClient, key: string): Promise<T | undefined> {
  if (!client.isReady) {
    return undefined;
  }
  const raw = await client.get(PREFIX + key);
  if (raw === null) {
    return undefined;
  }
  return JSON.parse(raw);
}

async function set<T>(
  client: RedisClient,
  key: string,
  value: T,
  opts: { ttlMs: number },
): Promise<void> {
  if (!client.isReady) {
    return;
  }
  await client.set(PREFIX + key, JSON.stringify(value), {
    expiration: { type: 'PX', value: opts.ttlMs },
  });
}

async function setIfAbsent<T>(
  client: RedisClient,
  key: string,
  value: T,
  opts: { ttlMs: number },
): Promise<boolean> {
  if (!client.isReady) {
    throw new Error('Redis is not ready');
  }
  const result = await client.set(PREFIX + key, JSON.stringify(value), {
    expiration: { type: 'PX', value: opts.ttlMs },
    condition: 'NX',
  });
  return result === 'OK';
}

async function remove(client: RedisClient, key: string | string[]): Promise<void> {
  if (!client.isReady) {
    return;
  }
  const keys = (Array.isArray(key) ? key : [key]).map((k) => PREFIX + k);
  if (keys.length === 0) {
    return;
  }
  await client.del(keys);
}

async function ping(client: RedisClient): Promise<void> {
  if (!client.isReady) {
    throw new Error('Redis is not ready');
  }
  await client.ping();
}

export function createRedisCache({ client }: { client: RedisClient }) {
  return {
    get: <T>(key: string) => get<T>(client, key),
    set: <T>(key: string, value: T, opts: { ttlMs: number }) => set(client, key, value, opts),
    setIfAbsent: <T>(key: string, value: T, opts: { ttlMs: number }) =>
      setIfAbsent(client, key, value, opts),
    delete: (key: string | string[]) => remove(client, key),
    ping: () => ping(client),
  } satisfies CacheAdapter & { ping: () => Promise<void> };
}

export type RedisCache = ReturnType<typeof createRedisCache>;
