import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, invalidate } from '@openora/core/server';
import { page as pageTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { PageNotFoundError } from './page.errors.js';
import { pageCacheKey, toPage } from './page.mappers.js';

export async function updatePage(
  deps: CmsDeps,
  input: {
    id: string;
    slug?: string;
    title?: string;
    content?: unknown;
    publishedAt?: string | null;
  },
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const existing = findOneOrThrow(
    await deps.drizzle.db.select().from(pageTable).where(eq(pageTable.id, input.id)),
    new PageNotFoundError(input.id),
  );

  const wasPublished = existing.publishedAt !== null;

  const patch: Partial<typeof pageTable.$inferInsert> = {};
  if (input.slug !== undefined) {
    patch.slug = input.slug;
  }
  if (input.title !== undefined) {
    patch.title = input.title;
  }
  if (input.content !== undefined) {
    patch.content = input.content as object;
  }
  if (input.publishedAt !== undefined) {
    patch.publishedAt = input.publishedAt ? new Date(input.publishedAt) : null;
  }

  const record = findOneOrThrow(
    await deps.drizzle.db
      .update(pageTable)
      .set(patch)
      .where(eq(pageTable.id, input.id))
      .returning(),
    new PageNotFoundError(input.id),
  );

  await invalidate(deps.cache, [existing.slug, input.slug ?? existing.slug].map(pageCacheKey));

  deps.events.emit('cms.page.updated', {
    pageId: record.id,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  const nowPublished = record.publishedAt !== null;
  if (!wasPublished && nowPublished) {
    deps.events.emit('cms.page.published', {
      pageId: record.id,
      slug: record.slug,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
  }

  return toPage(record);
}
