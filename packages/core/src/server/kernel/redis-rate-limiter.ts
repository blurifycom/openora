import type { Logger } from 'pino';
import type {
  RateLimiterAdapter,
  RateLimitOptions,
  RateLimitResult,
} from '@openora/core/contracts';
import type { RedisClient } from './redis-client.js';
import { createLogger } from './logger.js';

const PREFIX = 'rl:';

const CONSUME_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return { count, redis.call('PTTL', KEYS[1]) }
`;

type RedisRateLimiterOptions = {
  client: RedisClient;
};

type RedisRateLimiterDeps = RedisRateLimiterOptions & {
  logger: Logger;
};

async function consume(
  deps: RedisRateLimiterDeps,
  key: string,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  if (!deps.client.isReady) {
    return unavailable(deps, opts, { keyPrefix: key.split(':')[0] });
  }
  try {
    const reply = await deps.client.eval(CONSUME_SCRIPT, {
      keys: [PREFIX + key],
      arguments: [String(opts.windowMs)],
    });
    const [countRaw, pttlRaw] = Array.isArray(reply) ? reply : [];
    const count = Number(countRaw);
    const pttl = Number(pttlRaw);
    const allowed = count <= opts.limit;
    return { allowed, retryAfterMs: allowed ? 0 : Math.max(0, pttl) };
  } catch (err) {
    return unavailable(deps, opts, { keyPrefix: key.split(':')[0], err });
  }
}

async function reset(deps: RedisRateLimiterDeps, key: string): Promise<void> {
  if (!deps.client.isReady) {
    return;
  }
  try {
    await deps.client.del(PREFIX + key);
  } catch (err) {
    deps.logger.warn({ keyPrefix: key.split(':')[0], err }, 'rate limiter reset failed');
  }
}

function unavailable(
  deps: RedisRateLimiterDeps,
  opts: RateLimitOptions,
  ctx: Record<string, unknown>,
): RateLimitResult {
  deps.logger.warn(
    { ...ctx, onUnavailable: opts.onUnavailable ?? 'allow' },
    'rate limiter backend unavailable',
  );
  if (opts.onUnavailable === 'deny') {
    return { allowed: false, retryAfterMs: opts.windowMs, unavailable: true };
  }
  return { allowed: true, retryAfterMs: 0, unavailable: true };
}

export function createRedisRateLimiter({ client }: RedisRateLimiterOptions) {
  const deps: RedisRateLimiterDeps = { client, logger: createLogger('redis-rate-limiter') };
  return {
    consume: (key: string, opts: RateLimitOptions) => consume(deps, key, opts),
    reset: (key: string) => reset(deps, key),
  } satisfies RateLimiterAdapter;
}

export type RedisRateLimiter = ReturnType<typeof createRedisRateLimiter>;
