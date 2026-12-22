import { eq, asc } from 'drizzle-orm';
import { findOneOrThrow } from '@openora/core/server';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { CmsDeps } from '../shared/deps.js';
import { BannerConfigurationNotFoundError } from './configuration.errors.js';
import { toBannerConfiguration } from './configuration.mappers.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export async function getBannerConfiguration(deps: CmsDeps, id: string) {
  const record = findOneOrThrow(
    await deps.drizzle.db
      .select()
      .from(bannerConfigurationTable)
      .where(eq(bannerConfigurationTable.id, id)),
    new BannerConfigurationNotFoundError(id),
  );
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
