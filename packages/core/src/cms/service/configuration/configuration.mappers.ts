import type { BannerLayout } from '../../contract/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { ImageCountBounds } from './configuration.types.js';

export function toBannerConfiguration(
  record: {
    id: string;
    placement: string;
    layout: BannerLayout;
    isDefault: boolean;
    createdBy: string;
    createdAt: Date;
  },
  images: ReturnType<typeof toBannerImage>[],
  imageCountBounds: ImageCountBounds,
) {
  return {
    id: record.id,
    placement: record.placement,
    layout: record.layout,
    isDefault: record.isDefault,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    imageCountBounds,
    images,
  };
}

export function toBannerConfigurationSummary(
  record: {
    id: string;
    placement: string;
    layout: BannerLayout;
    isDefault: boolean;
    createdBy: string;
    createdAt: Date;
  },
  counts: { imageCount: number; slotCount: number },
  imageCountBounds: ImageCountBounds,
) {
  return {
    id: record.id,
    placement: record.placement,
    layout: record.layout,
    isDefault: record.isDefault,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    imageCountBounds,
    ...counts,
  };
}
