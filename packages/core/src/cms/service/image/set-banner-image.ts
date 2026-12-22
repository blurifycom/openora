import { eq, and } from 'drizzle-orm';
import {
  withAdvisoryXactLock,
  findOneOrThrow,
  invalidate,
  type AdminCaller,
} from '@openora/core/server';
import { DEFAULT_LOCALE, type SetBannerImageInput } from '../../contract/index.js';
import { validateBannerImageUrl } from '../../moderation/validate-banner-image-url.js';
import { bannerImage as bannerImageTable } from '../../schema/index.js';
import { BannerConfigurationNotFoundError } from '../configuration/configuration.errors.js';
import { findBannerConfiguration } from '../configuration/find-banner-configuration.js';
import { imageCountBoundsFor } from '../configuration/image-count-bounds-for.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import {
  bannerConfigurationMutationLockKey,
  withBannerImageUrlLocks,
} from '../shared/with-banner-image-url-locks.js';
import { BannerImageHostNotAllowedError, BannerSlotLimitError } from './image.errors.js';
import { toBannerImage } from './image.mappers.js';
import { unreferencedBannerImageUrls } from './unreferenced-banner-image-urls.js';
import { actorFields } from '../shared/actor-fields.js';

export async function setBannerImage(
  deps: CmsDeps,
  input: SetBannerImageInput,
  actor: AdminCaller,
) {
  for (const url of [input.desktopImageUrl, input.mobileImageUrl]) {
    const result = validateBannerImageUrl(url, deps.allowedBannerImageHosts);
    if (!result.ok) {
      throw new BannerImageHostNotAllowedError(result.reason);
    }
  }

  const locale = input.locale ?? DEFAULT_LOCALE;
  const { configuration, record, droppedImageUrls } = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(
      tx,
      bannerConfigurationMutationLockKey(input.bannerConfigurationId),
      async () => {
        const configuration = await findBannerConfiguration(tx, input.bannerConfigurationId);

        const positions = await tx
          .selectDistinct({ sortOrder: bannerImageTable.sortOrder })
          .from(bannerImageTable)
          .where(eq(bannerImageTable.bannerConfigurationId, configuration.id));
        const max = imageCountBoundsFor(deps, configuration).max;
        if (
          positions.length >= max &&
          !positions.some((slot) => slot.sortOrder === input.sortOrder)
        ) {
          throw new BannerSlotLimitError(max);
        }

        const [replaced] = await tx
          .select({
            desktopImageUrl: bannerImageTable.desktopImageUrl,
            mobileImageUrl: bannerImageTable.mobileImageUrl,
          })
          .from(bannerImageTable)
          .where(
            and(
              eq(bannerImageTable.bannerConfigurationId, input.bannerConfigurationId),
              eq(bannerImageTable.sortOrder, input.sortOrder),
              eq(bannerImageTable.locale, locale),
            ),
          );
        const retained = new Set([input.desktopImageUrl, input.mobileImageUrl]);
        const droppedImageUrlCandidates = replaced
          ? [replaced.desktopImageUrl, replaced.mobileImageUrl].filter((url) => !retained.has(url))
          : [];

        return withBannerImageUrlLocks(
          tx,
          [
            input.desktopImageUrl,
            input.mobileImageUrl,
            ...(replaced ? [replaced.desktopImageUrl, replaced.mobileImageUrl] : []),
          ],
          async () => {
            const fields = {
              desktopImageUrl: input.desktopImageUrl,
              mobileImageUrl: input.mobileImageUrl,
              linkUrl: input.linkUrl ?? null,
              desktopImageSizeBytes: input.desktopImageSizeBytes ?? null,
              mobileImageSizeBytes: input.mobileImageSizeBytes ?? null,
            };
            const record = findOneOrThrow(
              await tx
                .insert(bannerImageTable)
                .values({
                  bannerConfigurationId: input.bannerConfigurationId,
                  sortOrder: input.sortOrder,
                  locale,
                  ...fields,
                })
                .onConflictDoUpdate({
                  target: [
                    bannerImageTable.bannerConfigurationId,
                    bannerImageTable.sortOrder,
                    bannerImageTable.locale,
                  ],
                  set: fields,
                })
                .returning(),
              new BannerConfigurationNotFoundError(input.bannerConfigurationId),
            );

            const droppedImageUrls = await unreferencedBannerImageUrls(
              tx,
              droppedImageUrlCandidates,
            );
            return { configuration, record, droppedImageUrls };
          },
        );
      },
    ),
  );

  if (configuration.isDefault) {
    await invalidate(deps.cache, publicBannerCacheEpochKey(configuration.placement));
  }

  deps.events.emit('cms.banner.image.set', {
    bannerImageId: record.id,
    bannerConfigurationId: input.bannerConfigurationId,
    droppedImageUrls,
    ...actorFields(actor),
  });
  return toBannerImage(record);
}
