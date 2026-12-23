import { ORPCError } from '@orpc/server';
import type { RateLimiterAdapter, RateLimitOptions } from '@openora/core/contracts';

export function makeRateLimitError(
  retryAfterMs: number,
): ORPCError<'TOO_MANY_REQUESTS', { retryAfterMs: number }> {
  return new ORPCError('TOO_MANY_REQUESTS', {
    message: 'Too many requests. Please try again later.',
    data: { retryAfterMs },
  });
}

export async function assertRateLimit<K extends string = string>(
  limiter: RateLimiterAdapter<K> | undefined,
  key: K,
  opts: RateLimitOptions,
): Promise<void> {
  if (!limiter) {
    return;
  }
  const { allowed, retryAfterMs } = await limiter.consume(key, opts);
  if (!allowed) {
    throw makeRateLimitError(retryAfterMs);
  }
}

export async function verifyWithinFailureLimit<K extends string = string>(
  limiter: RateLimiterAdapter<K> | undefined,
  key: K,
  opts: RateLimitOptions,
  verify: () => boolean | Promise<boolean>,
): Promise<boolean> {
  if (!limiter?.peek) {
    await assertRateLimit(limiter, key, opts);
    return verify();
  }
  const { allowed, retryAfterMs } = await limiter.peek(key, opts);
  if (!allowed) {
    throw makeRateLimitError(retryAfterMs);
  }
  let verified = false;
  try {
    verified = await verify();
  } finally {
    if (!verified) {
      await limiter.consume(key, opts);
    }
  }
  return verified;
}
