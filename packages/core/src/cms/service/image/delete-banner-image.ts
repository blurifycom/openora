import { eq } from 'drizzle-orm';
import {
  findOneOrThrow,
  withAdvisoryXactLock,
  invalidate,
  type AdminCaller,
} from '@openora/core/server';
import {
  bannerImage as bannerImageTable,
  bannerConfiguration as bannerConfigurationTable,
} from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import {
  bannerConfigurationMutationLockKey,
  withBannerImageUrlLocks,
} from '../shared/with-banner-image-url-locks.js';
import { BannerImageNotFoundError } from './image.errors.js';
import { unreferencedBannerImageUrls } from './unreferenced-banner-image-urls.js';
import { actorFields } from '../shared/actor-fields.js';

export async function deleteBannerImage(
  deps: CmsDeps,
  id: string,
  actor: AdminCaller,
): Promise<{ success: true }> {
  const { existing, configuration, droppedImageUrls } = await deps.drizzle.db.transaction(
    async (tx) => {
      const initial = findOneOrThrow(
        await tx
          .select({ bannerConfigurationId: bannerImageTable.bannerConfigurationId })
          .from(bannerImageTable)
          .where(eq(bannerImageTable.id, id)),
        new BannerImageNotFoundError(id),
      );

      return withAdvisoryXactLock(
        tx,
        bannerConfigurationMutationLockKey(initial.bannerConfigurationId),
        async () => {
          const existing = findOneOrThrow(
            await tx.select().from(bannerImageTable).where(eq(bannerImageTable.id, id)),
            new BannerImageNotFoundError(id),
          );
          return withBannerImageUrlLocks(
            tx,
            [existing.desktopImageUrl, existing.mobileImageUrl],
            async () => {
              const [deleted] = await tx
                .delete(bannerImageTable)
                .where(eq(bannerImageTable.id, id))
                .returning();
              if (!deleted) {
                throw new BannerImageNotFoundError(id);
              }
              const [configuration] = await tx
                .select({
                  placement: bannerConfigurationTable.placement,
                  isDefault: bannerConfigurationTable.isDefault,
                })
                .from(bannerConfigurationTable)
                .where(eq(bannerConfigurationTable.id, deleted.bannerConfigurationId));
              const droppedImageUrls = await unreferencedBannerImageUrls(tx, [
                deleted.desktopImageUrl,
                deleted.mobileImageUrl,
              ]);
              return { existing: deleted, configuration, droppedImageUrls };
            },
          );
        },
      );
    },
  );
  if (configuration?.isDefault) {
    await invalidate(deps.cache, publicBannerCacheEpochKey(configuration.placement));
  }

  deps.events.emit('cms.banner.image.deleted', {
    bannerImageId: id,
    bannerConfigurationId: existing.bannerConfigurationId,
    droppedImageUrls,
    ...actorFields(actor),
  });
  return { success: true };
}
