import { eq, desc } from 'drizzle-orm';
import { bannerConfiguration as bannerConfigurationTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { toBannerConfigurationSummary } from './configuration.mappers.js';
import { imageCountsByConfiguration } from './image-counts-by-configuration.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export async function listBannerConfigurationsByPlacement(deps: CmsDeps, placement: string) {
  const configs = await deps.drizzle.db
    .select()
    .from(bannerConfigurationTable)
    .where(eq(bannerConfigurationTable.placement, placement))
    .orderBy(desc(bannerConfigurationTable.createdAt));

  const countByConfig = await imageCountsByConfiguration(
    deps,
    configs.map((c) => c.id),
  );

  return configs.map((record) =>
    toBannerConfigurationSummary(
      record,
      countByConfig.get(record.id) ?? { imageCount: 0, slotCount: 0 },
      imageCountBoundsFor(deps, record),
    ),
  );
}
