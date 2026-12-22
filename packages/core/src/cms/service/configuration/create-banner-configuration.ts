import { eq, desc, asc } from 'drizzle-orm';
import { withAdvisoryXactLock, findOneOrThrow, type AdminCaller } from '@openora/core/server';
import type { CreateBannerConfigurationInput } from '../../contract/index.js';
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
import { actorFields } from '../shared/actor-fields.js';

export async function createBannerConfiguration(
  deps: CmsDeps,
  input: CreateBannerConfigurationInput,
  actor: AdminCaller,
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
            createdBy: actor.userId,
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
      ...actorFields(actor),
    });
  }
  return toBannerConfiguration(record, images, imageCountBoundsFor(deps, record));
}
