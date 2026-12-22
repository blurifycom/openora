import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, invalidate } from '@openora/core/server';
import { page as pageTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { PageNotFoundError } from './page.errors.js';
import { pageCacheKey } from './page.mappers.js';

export async function deletePage(
  deps: CmsDeps,
  id: string,
  actorId: User['id'],
  meta?: ClientMeta,
): Promise<{ success: true }> {
  const existing = findOneOrThrow(
    await deps.drizzle.db.select().from(pageTable).where(eq(pageTable.id, id)),
    new PageNotFoundError(id),
  );
  await deps.drizzle.db.delete(pageTable).where(eq(pageTable.id, id));
  await invalidate(deps.cache, pageCacheKey(existing.slug));
  deps.events.emit('cms.page.deleted', {
    pageId: id,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return { success: true };
}
