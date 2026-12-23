import { createHash, randomUUID } from 'node:crypto';
import {
  MINUTE_MS,
  RATE_LIMIT_KEYS,
  makeRateLimitKey,
  type CacheAdapter,
  type RateLimiterAdapter,
  type RateLimitKey,
} from '@openora/core/contracts';
import { assertRateLimit, cached, invalidate } from '@openora/core/server';

const CATALOG_CACHE_TTL_MS = 30_000;
const CATALOG_EPOCH_KEY = 'gaming:catalog:epoch';
const CATALOG_SEARCH_RATE_LIMIT = { limit: 300, windowMs: MINUTE_MS };

type CatalogSearchScope = 'games' | 'lobby';

function catalogEntryKey(epoch: string, key: string): string {
  return `gaming:catalog:${epoch}:${key}`;
}

function searchSlotKey(term: string): string {
  return `search:${createHash('sha256').update(term).digest('hex').slice(0, 2)}`;
}

export async function cachedCatalog<T>(
  cache: CacheAdapter | undefined,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const epoch = await cached(cache, CATALOG_EPOCH_KEY, CATALOG_CACHE_TTL_MS, async () =>
    randomUUID(),
  );
  return cached(cache, catalogEntryKey(epoch, key), CATALOG_CACHE_TTL_MS, load);
}

export function invalidateCatalog(cache: CacheAdapter | undefined): Promise<void> {
  return invalidate(cache, CATALOG_EPOCH_KEY);
}

export function normalizeSearchTerm(term: string): string {
  return term.trim().replace(/\s+/g, ' ');
}

export async function cachedCatalogSearch<T>(
  cache: CacheAdapter | undefined,
  scope: CatalogSearchScope,
  { q, ...filters }: { q: string } & Record<string, string | number | undefined>,
  load: () => Promise<T>,
): Promise<T> {
  const search = JSON.stringify([scope, q.toLowerCase(), filters]);
  const slot = await cachedCatalog(cache, searchSlotKey(search), async () => ({
    search,
    result: await load(),
  }));
  return slot.search === search ? slot.result : load();
}

export function limitCatalogSearch(
  limiter: RateLimiterAdapter<RateLimitKey> | undefined,
  ip: string | null | undefined,
): Promise<void> {
  return assertRateLimit(
    limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.CATALOG_SEARCH_IP, ip ?? 'unknown'),
    CATALOG_SEARCH_RATE_LIMIT,
  );
}
