import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestRedis, type TestRedis } from '@openora/core/testing';
import { RedisCache } from '@openora/core/server';
import { cachedCatalogSearch, invalidateCatalog, normalizeSearchTerm } from '../catalog-cache.js';

let redis: TestRedis;
let cache: RedisCache;

beforeAll(async () => {
  redis = await createTestRedis();
  cache = new RedisCache(redis.client);
});

beforeEach(() => invalidateCatalog(cache));

afterAll(() => redis.quit());

const search = (q: string, page = 1) =>
  cachedCatalogSearch(cache, 'games', { q, page }, async () => `${q}/${page}`);

describe('catalog search cache', () => {
  it('holds a bounded number of entries and never answers one term with another', async () => {
    const terms = Array.from({ length: 2_000 }, (_, index) => `term ${index}`);

    const answers = await Promise.all(terms.map((term) => search(term)));

    expect(answers).toStrictEqual(terms.map((term) => `${term}/1`));
    const keys = await redis.client.keys('*gaming:catalog:*:search:*');
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.length).toBeLessThanOrEqual(256);
  });

  it('keeps the pages and the scopes of one term apart', async () => {
    expect(await search('book', 1)).toBe('book/1');
    expect(await search('book', 2)).toBe('book/2');
    expect(
      await cachedCatalogSearch(cache, 'lobby', { q: 'book', page: 1 }, async () => 'lobby'),
    ).toBe('lobby');
  });

  it('loads a term again after the catalog changes', async () => {
    let loads = 0;
    const count = () =>
      cachedCatalogSearch(cache, 'games', { q: 'reload' }, async () => (loads += 1));

    await count();
    expect(await count()).toBe(1);
    await invalidateCatalog(cache);
    expect(await count()).toBe(2);
  });

  it.each([
    ['  book  of   ra ', 'book of ra'],
    ['book\tof\nra', 'book of ra'],
    ['', ''],
  ])('reads %j as %j', (term, expected) => {
    expect(normalizeSearchTerm(term)).toBe(expected);
  });
});
