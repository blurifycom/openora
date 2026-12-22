import type { bannerConfiguration, BannerImageRow } from '../../schema/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { CmsDeps } from '../shared/deps.js';
import { toBannerConfiguration } from './configuration.mappers.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export function toPlacementSummary(
  deps: CmsDeps,
  {
    placement,
    defaultRow,
    images,
    updatedAt,
  }: {
    placement: string;
    defaultRow: typeof bannerConfiguration.$inferSelect | undefined;
    images: BannerImageRow[];
    updatedAt?: Date;
  },
) {
  return {
    placement,
    defaultConfigurationId: defaultRow?.id ?? null,
    defaultConfiguration: defaultRow
      ? toBannerConfiguration(
          defaultRow,
          images.map(toBannerImage),
          imageCountBoundsFor(deps, defaultRow),
        )
      : null,
    updatedAt: (defaultRow?.updatedAt ?? updatedAt ?? new Date()).toISOString(),
  };
}
