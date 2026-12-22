import { eq, asc, sql, inArray } from 'drizzle-orm';
import {
  bannerSchedule as bannerScheduleTable,
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import { toBannerConfigurationSummary } from '../configuration/configuration.mappers.js';
import { imageCountBoundsFor } from '../configuration/image-count-bounds-for.js';
import type { CmsDeps } from '../shared/deps.js';
import { toBannerSchedule } from './schedule.mappers.js';

export async function listBannerSchedulesByPlacement(deps: CmsDeps, placement: string) {
  const rows = await deps.drizzle.db
    .select({ schedule: bannerScheduleTable, configuration: bannerConfigurationTable })
    .from(bannerScheduleTable)
    .innerJoin(
      bannerConfigurationTable,
      eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
    )
    .where(eq(bannerConfigurationTable.placement, placement))
    .orderBy(asc(bannerScheduleTable.startsAt));

  const configIds = rows.map((r) => r.configuration.id);
  const counts = configIds.length
    ? await deps.drizzle.db
        .select({
          bannerConfigurationId: bannerImageTable.bannerConfigurationId,
          imageCount: sql<number>`count(*)::int`,
          slotCount: sql<number>`count(distinct ${bannerImageTable.sortOrder})::int`,
        })
        .from(bannerImageTable)
        .where(inArray(bannerImageTable.bannerConfigurationId, configIds))
        .groupBy(bannerImageTable.bannerConfigurationId)
    : [];
  const countByConfig = new Map(
    counts.map(({ bannerConfigurationId, ...count }) => [bannerConfigurationId, count]),
  );

  return rows.map((r) => ({
    ...toBannerSchedule(r.schedule),
    configuration: toBannerConfigurationSummary(
      r.configuration,
      countByConfig.get(r.configuration.id) ?? { imageCount: 0, slotCount: 0 },
      imageCountBoundsFor(deps, r.configuration),
    ),
  }));
}
