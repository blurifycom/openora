import { eq, and } from 'drizzle-orm';
import { invalidate, type AdminCaller } from '@openora/core/server';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerSchedule as bannerScheduleTable,
} from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { BannerConfigurationHasScheduleError } from './configuration.errors.js';
import { withPlacementScheduleLock } from './find-banner-configuration.js';
import { getPlacementSummary } from './get-placement-summary.js';
import { assertBannerConfigurationImageCount } from './image-count-bounds-for.js';
import { actorFields } from '../shared/actor-fields.js';

export async function setDefaultBannerConfiguration(deps: CmsDeps, id: string, actor: AdminCaller) {
  const placement = await deps.drizzle.db.transaction((tx) =>
    withPlacementScheduleLock(tx, id, async (config) => {
      const [schedule] = await tx
        .select({ id: bannerScheduleTable.id })
        .from(bannerScheduleTable)
        .where(eq(bannerScheduleTable.bannerConfigurationId, id));
      if (schedule) {
        throw new BannerConfigurationHasScheduleError();
      }
      await assertBannerConfigurationImageCount(deps, tx, config);

      await tx
        .update(bannerConfigurationTable)
        .set({ isDefault: false })
        .where(
          and(
            eq(bannerConfigurationTable.placement, config.placement),
            eq(bannerConfigurationTable.isDefault, true),
          ),
        );
      await tx
        .update(bannerConfigurationTable)
        .set({ isDefault: true })
        .where(eq(bannerConfigurationTable.id, id));

      return config.placement;
    }),
  );

  await invalidate(deps.cache, publicBannerCacheEpochKey(placement));
  deps.events.emit('cms.banner.configuration.set_default', {
    bannerConfigurationId: id,
    ...actorFields(actor),
  });
  return getPlacementSummary(deps, placement);
}
