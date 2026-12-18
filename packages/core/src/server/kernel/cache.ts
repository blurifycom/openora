import type { CacheAdapter } from '@openora/core/contracts';
import { createLogger } from './logger.js';

const logger = createLogger('cache');

const loadsInFlight = new WeakMap<CacheAdapter, Map<string, Promise<unknown>>>();

function loadsFor(cache: CacheAdapter): Map<string, Promise<unknown>> {
  let loads = loadsInFlight.get(cache);
  if (!loads) {
    loads = new Map();
    loadsInFlight.set(cache, loads);
  }
  return loads;
}

export async function cached<T>(
  cache: CacheAdapter | undefined,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  keep: (value: T) => boolean = () => true,
): Promise<T> {
  if (!cache) {
    return loader();
  }

  const loads = loadsFor(cache);
  const pending = loads.get(key);
  if (pending) {
    return pending as Promise<T>;
  }

  const load: Promise<T> = readThrough(
    cache,
    key,
    ttlMs,
    loader,
    keep,
    () => loads.get(key) === load,
  );
  loads.set(key, load);
  const release = () => {
    if (loads.get(key) === load) {
      loads.delete(key);
    }
  };
  void load.then(release, release);
  return load;
}

async function readThrough<T>(
  cache: CacheAdapter,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  keep: (value: T) => boolean,
  stillCurrent: () => boolean,
): Promise<T> {
  let hit: T | undefined;
  try {
    hit = await cache.get<T>(key);
  } catch (err) {
    logger.warn({ key, err }, 'cache get failed');
    hit = undefined;
  }
  if (hit !== undefined) {
    return hit;
  }

  const value = await loader();
  if (!keep(value) || !stillCurrent()) {
    return value;
  }
  try {
    await cache.set(key, value, { ttlMs });
  } catch (err) {
    logger.warn({ key, err }, 'cache set failed');
  }
  return value;
}

export async function invalidate(
  cache: CacheAdapter | undefined,
  keys: string | string[],
): Promise<void> {
  if (!cache) {
    return;
  }
  const loads = loadsInFlight.get(cache);
  for (const key of Array.isArray(keys) ? keys : [keys]) {
    loads?.delete(key);
  }
  try {
    await cache.delete(keys);
  } catch (err) {
    logger.warn({ keys, err }, 'cache invalidate failed');
  }
}
