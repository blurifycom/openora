import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createBullMqJobQueue,
  createDrizzleService,
  createRedisCache,
  createRedisClient,
  DRIZZLE,
  READINESS_REUSE_MS,
} from '@openora/core/server';
import type { CacheAdapter } from '@openora/core/contracts';
import { CACHE, JOB_QUEUE } from '@openora/core/contracts';
import { bootE2e, closeE2e, type E2e } from '../index.js';

const UNREACHABLE_REDIS_URL = 'redis://127.0.0.1:1';
const UNREACHABLE_DATABASE_URL = 'postgres://nobody:secret-password@127.0.0.1:1/missing';

let e2e: E2e;
let restore: Array<() => void> = [];

beforeAll(async () => {
  e2e = await bootE2e();
}, 180_000);

afterEach(async () => {
  for (const undo of restore) {
    undo();
  }
  restore = [];
  vi.restoreAllMocks();
  await new Promise((resolve) => setTimeout(resolve, READINESS_REUSE_MS + 50));
});

afterAll(async () => {
  await closeE2e(e2e);
});

async function probe(path: string): Promise<{ status: number; text: string; body: unknown }> {
  const res = await e2e.app.app.request(path);
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}

describe('health probes', () => {
  it('answers /healthz without touching a dependency', async () => {
    const { container } = e2e.app;
    const original = container.get(DRIZZLE);
    const originalCache = container.get(CACHE);
    const originalQueue = container.get(JOB_QUEUE);
    container.register(DRIZZLE, () => {
      throw new Error('liveness must not resolve the database');
    });
    container.register(CACHE, () => {
      throw new Error('liveness must not resolve the cache');
    });
    container.register(JOB_QUEUE, () => {
      throw new Error('liveness must not resolve the job queue');
    });
    restore.push(() => {
      container.register(DRIZZLE, () => original);
      container.register(CACHE, () => originalCache);
      container.register(JOB_QUEUE, () => originalQueue);
    });
    const res = await probe('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('keeps /health answering with a status and timestamp', async () => {
    const res = await probe('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', timestamp: expect.any(String) });
  });

  it('reports every dependency healthy on /readyz', async () => {
    const res = await probe('/readyz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      checks: { database: 'ok', cache: 'ok', jobQueue: 'ok' },
    });
  });

  it('answers 503 naming the database when postgres is unreachable', async () => {
    const { container } = e2e.app;
    const original = container.get(DRIZZLE);
    const unreachable = createDrizzleService(UNREACHABLE_DATABASE_URL);
    container.register(DRIZZLE, () => unreachable);
    restore.push(() => container.register(DRIZZLE, () => original));
    const res = await probe('/readyz');
    await unreachable.dispose();
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'unavailable',
      checks: { database: 'fail', cache: 'ok', jobQueue: 'ok' },
    });
    expect(res.text).not.toContain('secret-password');
    expect(res.text).not.toContain('127.0.0.1');
    expect(res.text).not.toContain('ECONNREFUSED');
  });

  it('answers 503 naming cache and jobQueue when redis is unreachable', async () => {
    const { container } = e2e.app;
    const redis = createRedisClient(UNREACHABLE_REDIS_URL);
    const queue = createBullMqJobQueue(UNREACHABLE_REDIS_URL);
    const originalCache = container.get(CACHE);
    const originalQueue = container.get(JOB_QUEUE);
    container.register(CACHE, () => createRedisCache({ client: redis }));
    container.register(JOB_QUEUE, () => queue);
    restore.push(() => {
      container.register(CACHE, () => originalCache);
      container.register(JOB_QUEUE, () => originalQueue);
    });
    const res = await probe('/readyz');
    await Promise.allSettled([redis.close(), queue.close()]);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'unavailable',
      checks: { database: 'ok', cache: 'fail', jobQueue: 'fail' },
    });
    expect(res.text).not.toContain('redis://');
    expect(res.text).not.toContain('127.0.0.1');
  });

  it('fails a check whose dependency hangs within the probe timeout', async () => {
    const { container } = e2e.app;
    const originalCache = container.get(CACHE);
    const hanging: CacheAdapter = {
      get: (key) => originalCache.get(key),
      set: (key, value, opts) => originalCache.set(key, value, opts),
      setIfAbsent: (key, value, opts) => originalCache.setIfAbsent(key, value, opts),
      delete: (key) => originalCache.delete(key),
      ping: () => new Promise<void>(() => undefined),
    };
    container.register(CACHE, () => hanging);
    restore.push(() => container.register(CACHE, () => originalCache));
    const started = Date.now();
    const res = await probe('/readyz');
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'unavailable',
      checks: { database: 'ok', cache: 'fail', jobQueue: 'ok' },
    });
  });

  it('runs one check round for a burst of concurrent /readyz requests', async () => {
    const drizzle = e2e.app.container.get(DRIZZLE);
    const ping = vi.spyOn(drizzle, 'ping');
    const responses = await Promise.all(Array.from({ length: 25 }, () => probe('/readyz')));
    expect(responses.every((res) => res.status === 200)).toBe(true);
    expect(ping).toHaveBeenCalledTimes(1);
  });
});
