import { and, eq, isNotNull } from 'drizzle-orm';
import { cached, findOneOrThrow } from '@openora/core/server';
import { page as pageTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { CMS_CACHE_TTL_MS } from '../shared/public-banner-cache-key.js';
import { PageNotFoundError } from './page.errors.js';
import { pageCacheKey, toPage } from './page.mappers.js';

export async function getPage(deps: CmsDeps, slug: string) {
  return cached(deps.cache, pageCacheKey(slug), CMS_CACHE_TTL_MS, async () => {
    const record = findOneOrThrow(
      await deps.drizzle.db
        .select()
        .from(pageTable)
        .where(and(eq(pageTable.slug, slug), isNotNull(pageTable.publishedAt))),
      new PageNotFoundError(slug),
    );
    return toPage(record);
  });
}
