import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestRedis, type TestRedis } from '@openora/core/testing';
import { verifyWithinFailureLimit } from '../rate-limiter.js';
import { RedisRateLimiter } from '../redis-rate-limiter.js';

const opts = { limit: 2, windowMs: 60_000 };

let redis: TestRedis;

beforeAll(async () => {
  redis = await createTestRedis();
});

afterAll(() => redis.quit());

it('peek reports the limit without using it up', async () => {
  const limiter = new RedisRateLimiter(redis.client);
  const key = randomUUID();

  await limiter.consume(key, opts);
  await limiter.peek(key, opts);
  expect(await limiter.peek(key, opts)).toEqual({ allowed: true, retryAfterMs: 0 });

  await limiter.consume(key, opts);
  const spent = await limiter.peek(key, opts);
  expect(spent.allowed).toBe(false);
  expect(spent.retryAfterMs).toBeGreaterThan(0);
});

it('counts a verifier that throws as a failure and passes the error on', async () => {
  const limiter = new RedisRateLimiter(redis.client);
  const key = randomUUID();
  const verify = vi.fn(() => Promise.reject(new Error('keys unavailable')));
  const attempt = () => verifyWithinFailureLimit(limiter, key, opts, verify);

  await expect(attempt()).rejects.toThrow('keys unavailable');
  await expect(attempt()).rejects.toThrow('keys unavailable');
  await expect(attempt()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  expect(verify).toHaveBeenCalledTimes(2);
});

it('counts every call before verifying when the limiter cannot peek', async () => {
  const redisLimiter = new RedisRateLimiter(redis.client);
  const limiter = {
    consume: redisLimiter.consume.bind(redisLimiter),
    reset: redisLimiter.reset.bind(redisLimiter),
  };
  const key = randomUUID();
  const verify = vi.fn(() => true);
  const attempt = () => verifyWithinFailureLimit(limiter, key, opts, verify);

  expect(await attempt()).toBe(true);
  expect(await attempt()).toBe(true);
  await expect(attempt()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  expect(verify).toHaveBeenCalledTimes(2);
});
