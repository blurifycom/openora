import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock, findOneOrThrow } from '@openora/core/server';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerSchedule as bannerScheduleTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import { unreferencedBannerImageUrls } from '../image/unreferenced-banner-image-urls.js';
import type { CmsDeps } from '../shared/deps.js';
import {
  bannerConfigurationMutationLockKey,
  withBannerImageUrlLocks,
} from '../shared/with-banner-image-url-locks.js';
import {
  BannerConfigurationNotFoundError,
  BannerConfigurationIsDefaultError,
  BannerConfigurationHasScheduleError,
} from './configuration.errors.js';

export async function deleteBannerConfiguration(
  deps: CmsDeps,
  id: string,
  actorId: User['id'],
  meta?: ClientMeta,
): Promise<{ success: true }> {
  const droppedImageUrls = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, bannerConfigurationMutationLockKey(id), async () => {
      const existing = findOneOrThrow(
        await tx.select().from(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id)),
        new BannerConfigurationNotFoundError(id),
      );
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
      return withBannerImageUrlLocks(tx, imageUrls, async () => {
        await tx.delete(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id));
        return unreferencedBannerImageUrls(tx, imageUrls);
      });
    }),
  );
  deps.events.emit('cms.banner.configuration.deleted', {
    bannerConfigurationId: id,
    droppedImageUrls,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return { success: true };
}
