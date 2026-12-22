import { and, eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  type BannerLayout,
  BANNER_IMAGE_COUNT_BOUNDS,
  DEFAULT_LOCALE,
} from '../../contract/index.js';
import { bannerImage as bannerImageTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { BannerConfigurationImageCountError } from './configuration.errors.js';

export function imageCountBoundsFor(
  deps: CmsDeps,
  configuration: { placement: string; layout: BannerLayout },
) {
  return (
    deps.bannerImageCountBounds[configuration.placement]?.[configuration.layout] ??
    BANNER_IMAGE_COUNT_BOUNDS[configuration.layout]
  );
}

export async function assertBannerConfigurationImageCount(
  deps: CmsDeps,
  tx: DrizzleTx,
  configuration: { id: Uuid; placement: string; layout: BannerLayout },
) {
  const slotRows = await tx
    .select({ sortOrder: bannerImageTable.sortOrder })
    .from(bannerImageTable)
    .where(
      and(
        eq(bannerImageTable.bannerConfigurationId, configuration.id),
        eq(bannerImageTable.locale, DEFAULT_LOCALE),
      ),
    );
  const slotCount = new Set(slotRows.map((row) => row.sortOrder)).size;
  const bounds = imageCountBoundsFor(deps, configuration);
  if (slotCount < bounds.min || slotCount > bounds.max) {
    throw new BannerConfigurationImageCountError(configuration.layout, bounds, slotCount);
  }
}
