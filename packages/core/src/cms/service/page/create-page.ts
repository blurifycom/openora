import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, invalidate } from '@openora/core/server';
import { page as pageTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { PageNotFoundError } from './page.errors.js';
import { pageCacheKey, toPage } from './page.mappers.js';

export async function createPage(
  deps: CmsDeps,
  input: {
    slug: string;
    title: string;
    content?: unknown;
    publishedAt?: string;
  },
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const record = findOneOrThrow(
    await deps.drizzle.db
      .insert(pageTable)
      .values({
        slug: input.slug,
        title: input.title,
        content: (input.content ?? {}) as object,
        publishedAt: input.publishedAt ? new Date(input.publishedAt) : null,
      })
      .returning(),
    new PageNotFoundError(input.slug),
  );
  await invalidate(deps.cache, pageCacheKey(input.slug));
  deps.events.emit('cms.page.created', {
    pageId: record.id,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  if (record.publishedAt) {
    deps.events.emit('cms.page.published', {
      pageId: record.id,
      slug: record.slug,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
  }
  return toPage(record);
}
