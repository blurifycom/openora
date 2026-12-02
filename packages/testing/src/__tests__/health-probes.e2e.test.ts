import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  BullMqJobQueue,
  DrizzleService,
  RedisCache,
  createRedisClient,
  DRIZZLE,
} from '@openora/core/server';
import { CACHE, JOB_QUEUE } from '@openora/core/contracts';
import { bootE2e, closeE2e, type E2e } from '../index.js';

const UNREACHABLE_REDIS_URL = 'redis://127.0.0.1:1';
const UNREACHABLE_DATABASE_URL = 'postgres://nobody:secret-password@127.0.0.1:1/missing';

let e2e: E2e;
let restore: Array<() => void> = [];

beforeAll(async () => {
  e2e = await bootE2e();
}, 180_000);

afterEach(() => {
  for (const undo of restore) {
    undo();
  }
  restore = [];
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
    container.register(DRIZZLE, () => {
      throw new Error('liveness must not resolve the database');
    });
    restore.push(() => container.register(DRIZZLE, () => original));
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
    const unreachable = new DrizzleService(UNREACHABLE_DATABASE_URL);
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
    const queue = new BullMqJobQueue(UNREACHABLE_REDIS_URL);
    const originalCache = container.get(CACHE);
    const originalQueue = container.get(JOB_QUEUE);
    container.register(CACHE, () => new RedisCache(redis));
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
});
