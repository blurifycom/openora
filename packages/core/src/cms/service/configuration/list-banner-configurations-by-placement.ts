import { eq, desc, sql, inArray } from 'drizzle-orm';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { toBannerConfigurationSummary } from './configuration.mappers.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export async function listBannerConfigurationsByPlacement(deps: CmsDeps, placement: string) {
  const configs = await deps.drizzle.db
    .select()
    .from(bannerConfigurationTable)
    .where(eq(bannerConfigurationTable.placement, placement))
    .orderBy(desc(bannerConfigurationTable.createdAt));

  const ids = configs.map((c) => c.id);
  const counts = ids.length
    ? await deps.drizzle.db
        .select({
          bannerConfigurationId: bannerImageTable.bannerConfigurationId,
          imageCount: sql<number>`count(*)::int`,
          slotCount: sql<number>`count(distinct ${bannerImageTable.sortOrder})::int`,
        })
        .from(bannerImageTable)
        .where(inArray(bannerImageTable.bannerConfigurationId, ids))
        .groupBy(bannerImageTable.bannerConfigurationId)
    : [];
  const countByConfig = new Map(
    counts.map(({ bannerConfigurationId, ...count }) => [bannerConfigurationId, count]),
  );

  return configs.map((record) =>
    toBannerConfigurationSummary(
      record,
      countByConfig.get(record.id) ?? { imageCount: 0, slotCount: 0 },
      imageCountBoundsFor(deps, record),
    ),
  );
}
