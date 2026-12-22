import { eq, desc, asc } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock, findOneOrThrow } from '@openora/core/server';
import type { BannerLayout } from '../../contract/index.js';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { CmsDeps } from '../shared/deps.js';
import { bannerConfigurationCreateLockKey } from '../shared/with-banner-image-url-locks.js';
import { BannerConfigurationNotFoundError } from './configuration.errors.js';
import { toBannerConfiguration } from './configuration.mappers.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export async function createBannerConfiguration(
  deps: CmsDeps,
  input: { placement: string; layout: BannerLayout; reuseExisting?: boolean },
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const { record, images, created } = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, bannerConfigurationCreateLockKey(input.placement), async () => {
      if (input.reuseExisting) {
        const [existing] = await tx
          .select()
          .from(bannerConfigurationTable)
          .where(eq(bannerConfigurationTable.placement, input.placement))
          .orderBy(
            desc(bannerConfigurationTable.isDefault),
            desc(bannerConfigurationTable.createdAt),
            desc(bannerConfigurationTable.id),
          )
          .limit(1);
        if (existing) {
          const existingImages = await tx
            .select()
            .from(bannerImageTable)
            .where(eq(bannerImageTable.bannerConfigurationId, existing.id))
            .orderBy(asc(bannerImageTable.sortOrder));
          return { record: existing, images: existingImages.map(toBannerImage), created: false };
        }
      }
      const inserted = findOneOrThrow(
        await tx
          .insert(bannerConfigurationTable)
          .values({
            placement: input.placement,
            layout: input.layout,
            isDefault: false,
            createdBy: actorId,
          })
          .returning(),
        new BannerConfigurationNotFoundError(input.placement),
      );
      return { record: inserted, images: [], created: true };
    }),
  );
  if (created) {
    deps.events.emit('cms.banner.configuration.created', {
      bannerConfigurationId: record.id,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
  }
  return toBannerConfiguration(record, images, imageCountBoundsFor(deps, record));
}
