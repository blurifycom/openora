import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestRedis, type TestRedis } from '@openora/core/testing';
import { cached, invalidate } from '../cache.js';
import { createRedisCache, type RedisCache } from '../redis-cache.js';

const TTL_MS = 60_000;

type Gate<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
};

function gate<T>(): Gate<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) {
        resolve();
      } else if (Date.now() > deadline) {
        reject(new Error('condition not met in time'));
      } else {
        setTimeout(tick, 5);
      }
    };
    tick();
  });
}

function countingLoader<T>(result: () => Promise<T>) {
  const loader = () => {
    loader.calls += 1;
    return result();
  };
  loader.calls = 0;
  return loader;
}

describe('cached', () => {
  let redis: TestRedis;
  let cache: RedisCache;
  const freshKey = () => `cache-test:${randomUUID()}`;

  beforeAll(async () => {
    redis = await createTestRedis();
    cache = createRedisCache({ client: redis.client });
  });

  afterAll(async () => {
    await redis.quit();
  });

  it('runs the loader once for concurrent misses on one key and caches its value', async () => {
    const key = freshKey();
    const loaded = gate<{ id: string }>();
    const loader = countingLoader(() => loaded.promise);

    const callers = Array.from({ length: 10 }, () => cached(cache, key, TTL_MS, loader));
    await waitFor(() => loader.calls > 0);
    loaded.resolve({ id: 'a' });

    expect(await Promise.all(callers)).toEqual(Array.from({ length: 10 }, () => ({ id: 'a' })));
    expect(loader.calls).toBe(1);
    expect(await cache.get(key)).toEqual({ id: 'a' });
  });

  it('loads different keys independently', async () => {
    const [first, second] = [freshKey(), freshKey()];
    const loadFirst = countingLoader(async () => 'first');
    const loadSecond = countingLoader(async () => 'second');

    const results = await Promise.all([
      cached(cache, first, TTL_MS, loadFirst),
      cached(cache, second, TTL_MS, loadSecond),
      cached(cache, first, TTL_MS, loadFirst),
      cached(cache, second, TTL_MS, loadSecond),
    ]);

    expect(results).toEqual(['first', 'second', 'first', 'second']);
    expect([loadFirst.calls, loadSecond.calls]).toEqual([1, 1]);
  });

  it('hands a failed load to every waiting caller and loads again on the next call', async () => {
    const key = freshKey();
    const failing = gate<string>();
    const failingLoader = countingLoader(() => failing.promise);

    const callers = Array.from({ length: 3 }, () => cached(cache, key, TTL_MS, failingLoader));
    await waitFor(() => failingLoader.calls > 0);
    failing.reject(new Error('source down'));

    const outcomes = await Promise.allSettled(callers);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(failingLoader.calls).toBe(1);
    expect(await cache.get(key)).toBeUndefined();

    expect(await cached(cache, key, TTL_MS, async () => 'recovered')).toBe('recovered');
  });

  it('shares a value keep() refuses without caching it', async () => {
    const key = freshKey();
    const loader = countingLoader(async () => [] as string[]);
    const keepNonEmpty = (rows: string[]) => rows.length > 0;

    const results = await Promise.all(
      Array.from({ length: 3 }, () => cached(cache, key, TTL_MS, loader, keepNonEmpty)),
    );

    expect(results).toEqual([[], [], []]);
    expect(loader.calls).toBe(1);
    expect(await cache.get(key)).toBeUndefined();
    await cached(cache, key, TTL_MS, loader, keepNonEmpty);
    expect(loader.calls).toBe(2);
  });

  it('starts a fresh load after invalidate and drops the value of the load it overtook', async () => {
    const key = freshKey();
    const stale = gate<string>();
    const staleLoader = countingLoader(() => stale.promise);

    const before = cached(cache, key, TTL_MS, staleLoader);
    await waitFor(() => staleLoader.calls > 0);
    await invalidate(cache, [key, freshKey()]);
    const after = cached(cache, key, TTL_MS, async () => 'fresh');

    expect(await after).toBe('fresh');
    stale.resolve('stale');
    expect(await before).toBe('stale');
    expect(await cache.get(key)).toBe('fresh');
    expect(await cached(cache, key, TTL_MS, async () => 'reloaded')).toBe('fresh');
  });
});
