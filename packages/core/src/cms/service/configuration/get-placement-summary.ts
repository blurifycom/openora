import { and, eq, asc, sql } from 'drizzle-orm';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { CmsDeps } from '../shared/deps.js';
import { toBannerConfiguration } from './configuration.mappers.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export async function getPlacementSummary(deps: CmsDeps, placement: string) {
  const [defaultRow] = await deps.drizzle.db
    .select()
    .from(bannerConfigurationTable)
    .where(
      and(
        eq(bannerConfigurationTable.placement, placement),
        eq(bannerConfigurationTable.isDefault, true),
      ),
    );

  if (defaultRow) {
    const images = await deps.drizzle.db
      .select()
      .from(bannerImageTable)
      .where(eq(bannerImageTable.bannerConfigurationId, defaultRow.id))
      .orderBy(asc(bannerImageTable.sortOrder));
    return {
      placement,
      defaultConfigurationId: defaultRow.id,
      defaultConfiguration: toBannerConfiguration(
        defaultRow,
        images.map(toBannerImage),
        imageCountBoundsFor(deps, defaultRow),
      ),
      updatedAt: defaultRow.updatedAt.toISOString(),
    };
  }

  const [latest] = await deps.drizzle.db
    .select({ updatedAt: sql<string | null>`max(${bannerConfigurationTable.updatedAt})` })
    .from(bannerConfigurationTable)
    .where(eq(bannerConfigurationTable.placement, placement));

  return {
    placement,
    defaultConfigurationId: null,
    defaultConfiguration: null,
    updatedAt: (latest?.updatedAt ? new Date(latest.updatedAt) : new Date()).toISOString(),
  };
}
