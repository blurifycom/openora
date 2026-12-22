import { findOneOrThrow, invalidate, type AdminCaller, actorFields } from '@openora/core/server';
import { page as pageTable } from '../../schema/index.js';
import type { InferContractRouterInputs } from '@orpc/contract';
import type { cmsContract } from '../../contract/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { PageNotFoundError } from './page.errors.js';
import { pageCacheKey, toPage } from './page.mappers.js';

export async function createPage(
  deps: CmsDeps,
  input: InferContractRouterInputs<typeof cmsContract>['createPage'],
  actor: AdminCaller,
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
    ...actorFields(actor),
  });
  if (record.publishedAt) {
    deps.events.emit('cms.page.published', {
      pageId: record.id,
      slug: record.slug,
      ip: actor.ip,
      userAgent: actor.userAgent,
    });
  }
  return toPage(record);
}
