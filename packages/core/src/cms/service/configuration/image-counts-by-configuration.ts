import { sql, inArray } from 'drizzle-orm';
import { bannerImage } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';

export async function imageCountsByConfiguration(deps: CmsDeps, ids: string[]) {
  const counts = ids.length
    ? await deps.drizzle.db
        .select({
          bannerConfigurationId: bannerImage.bannerConfigurationId,
          imageCount: sql<number>`count(*)::int`,
          slotCount: sql<number>`count(distinct ${bannerImage.sortOrder})::int`,
        })
        .from(bannerImage)
        .where(inArray(bannerImage.bannerConfigurationId, ids))
        .groupBy(bannerImage.bannerConfigurationId)
    : [];
  return new Map(
    counts.map(({ bannerConfigurationId, ...count }) => [bannerConfigurationId, count]),
  );
}
