import { eq } from 'drizzle-orm';
import { withAdvisoryXactLock, type AdminCaller, actorFields } from '@openora/core/server';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerSchedule as bannerScheduleTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import { unreferencedBannerImageUrls } from '../image/unreferenced-banner-image-urls.js';
import type { CmsDeps } from '../shared/deps.js';
import {
  BannerConfigurationIsDefaultError,
  BannerConfigurationHasScheduleError,
} from './configuration.errors.js';
import { findBannerConfiguration } from './find-banner-configuration.js';
import { locks } from '../shared/locks.js';

export async function deleteBannerConfiguration(
  deps: CmsDeps,
  id: string,
  actor: AdminCaller,
): Promise<{ success: true }> {
  const droppedImageUrls = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, locks.bannerConfigurationMutationLockKey(id), async () => {
      const existing = await findBannerConfiguration(tx, id);
      if (existing.isDefault) {
        throw new BannerConfigurationIsDefaultError();
      }
      const [schedule] = await tx
        .select({ id: bannerScheduleTable.id })
        .from(bannerScheduleTable)
        .where(eq(bannerScheduleTable.bannerConfigurationId, id));
      if (schedule) {
        throw new BannerConfigurationHasScheduleError();
      }
      const images = await tx
        .select({
          desktopImageUrl: bannerImageTable.desktopImageUrl,
          mobileImageUrl: bannerImageTable.mobileImageUrl,
        })
        .from(bannerImageTable)
        .where(eq(bannerImageTable.bannerConfigurationId, id));
      const imageUrls = images.flatMap((image) => [image.desktopImageUrl, image.mobileImageUrl]);
      return locks.withBannerImageUrlLocks(tx, imageUrls, async () => {
        await tx.delete(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id));
        return unreferencedBannerImageUrls(tx, imageUrls);
      });
    }),
  );
  deps.events.emit('cms.banner.configuration.deleted', {
    bannerConfigurationId: id,
    droppedImageUrls,
    ...actorFields(actor),
  });
  return { success: true };
}
