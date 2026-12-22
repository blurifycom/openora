import { isNotNull, desc } from 'drizzle-orm';
import { page as pageTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';

export async function listPages(deps: CmsDeps) {
  const pages = await deps.drizzle.db
    .select({
      id: pageTable.id,
      slug: pageTable.slug,
      title: pageTable.title,
      publishedAt: pageTable.publishedAt,
      createdAt: pageTable.createdAt,
    })
    .from(pageTable)
    .where(isNotNull(pageTable.publishedAt))
    .orderBy(desc(pageTable.createdAt));
  return pages.map((p) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
    createdAt: p.createdAt.toISOString(),
  }));
}
