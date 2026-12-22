import type { BannerLayout } from '../../contract/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { ImageCountBounds } from './configuration.types.js';

type ConfigurationRecord = {
  id: string;
  placement: string;
  layout: BannerLayout;
  isDefault: boolean;
  createdBy: string;
  createdAt: Date;
};

const toConfigurationFields = (
  record: ConfigurationRecord,
  imageCountBounds: ImageCountBounds,
) => ({
  id: record.id,
  placement: record.placement,
  layout: record.layout,
  isDefault: record.isDefault,
  createdBy: record.createdBy,
  createdAt: record.createdAt.toISOString(),
  imageCountBounds,
});

export const toBannerConfiguration = (
  record: ConfigurationRecord,
  images: ReturnType<typeof toBannerImage>[],
  imageCountBounds: ImageCountBounds,
) => ({ ...toConfigurationFields(record, imageCountBounds), images });

export const toBannerConfigurationSummary = (
  record: ConfigurationRecord,
  counts: { imageCount: number; slotCount: number },
  imageCountBounds: ImageCountBounds,
) => ({ ...toConfigurationFields(record, imageCountBounds), ...counts });
