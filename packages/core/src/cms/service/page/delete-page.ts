import { eq } from 'drizzle-orm';
import { findOneOrThrow, invalidate, type AdminCaller } from '@openora/core/server';
import { page as pageTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { PageNotFoundError } from './page.errors.js';
import { pageCacheKey } from './page.mappers.js';
import { actorFields } from '../shared/actor-fields.js';

export async function deletePage(
  deps: CmsDeps,
  id: string,
  actor: AdminCaller,
): Promise<{ success: true }> {
  const existing = findOneOrThrow(
    await deps.drizzle.db.select().from(pageTable).where(eq(pageTable.id, id)),
    new PageNotFoundError(id),
  );
  await deps.drizzle.db.delete(pageTable).where(eq(pageTable.id, id));
  await invalidate(deps.cache, pageCacheKey(existing.slug));
  deps.events.emit('cms.page.deleted', {
    pageId: id,
    ...actorFields(actor),
  });
  return { success: true };
}
