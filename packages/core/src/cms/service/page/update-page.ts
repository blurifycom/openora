import { eq } from 'drizzle-orm';
import { findOneOrThrow, invalidate, type AdminCaller, actorFields } from '@openora/core/server';
import { page as pageTable } from '../../schema/index.js';
import type { InferContractRouterInputs } from '@orpc/contract';
import type { cmsContract } from '../../contract/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { PageNotFoundError } from './page.errors.js';
import { pageCacheKey, toPage } from './page.mappers.js';

export async function updatePage(
  deps: CmsDeps,
  input: InferContractRouterInputs<typeof cmsContract>['updatePage'],
  actor: AdminCaller,
) {
  const existing = findOneOrThrow(
    await deps.drizzle.db.select().from(pageTable).where(eq(pageTable.id, input.id)),
    new PageNotFoundError(input.id),
  );

  const wasPublished = existing.publishedAt !== null;

  const record = findOneOrThrow(
    await deps.drizzle.db
      .update(pageTable)
      .set({
        slug: input.slug,
        title: input.title,
        content: input.content as object | undefined,
        publishedAt:
          input.publishedAt === undefined
            ? undefined
            : input.publishedAt
              ? new Date(input.publishedAt)
              : null,
      })
      .where(eq(pageTable.id, input.id))
      .returning(),
    new PageNotFoundError(input.id),
  );

  await invalidate(deps.cache, [existing.slug, input.slug ?? existing.slug].map(pageCacheKey));

  deps.events.emit('cms.page.updated', {
    pageId: record.id,
    ...actorFields(actor),
  });
  const nowPublished = record.publishedAt !== null;
  if (!wasPublished && nowPublished) {
    deps.events.emit('cms.page.published', {
      pageId: record.id,
      slug: record.slug,
      ip: actor.ip,
      userAgent: actor.userAgent,
    });
  }

  return toPage(record);
}
