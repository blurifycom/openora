import { eq, asc } from 'drizzle-orm';
import {
  bannerSchedule as bannerScheduleTable,
  bannerConfiguration as bannerConfigurationTable,
} from '../../schema/index.js';
import { toBannerConfigurationSummary } from '../configuration/configuration.mappers.js';
import { imageCountsByConfiguration } from '../configuration/image-counts-by-configuration.js';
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

  const countByConfig = await imageCountsByConfiguration(
    deps,
    rows.map((r) => r.configuration.id),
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
