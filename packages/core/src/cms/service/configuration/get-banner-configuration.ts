import { eq, asc } from 'drizzle-orm';
import { bannerImage as bannerImageTable } from '../../schema/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { CmsDeps } from '../shared/deps.js';
import { toBannerConfiguration } from './configuration.mappers.js';
import { findBannerConfiguration } from './find-banner-configuration.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export async function getBannerConfiguration(deps: CmsDeps, id: string) {
  const record = await findBannerConfiguration(deps.drizzle.db, id);
  const images = await deps.drizzle.db
    .select()
    .from(bannerImageTable)
    .where(eq(bannerImageTable.bannerConfigurationId, id))
    .orderBy(asc(bannerImageTable.sortOrder));
  return toBannerConfiguration(
    record,
    images.map(toBannerImage),
    imageCountBoundsFor(deps, record),
  );
}
