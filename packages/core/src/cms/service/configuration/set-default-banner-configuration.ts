import { eq, and } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, withAdvisoryXactLock, invalidate } from '@openora/core/server';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerSchedule as bannerScheduleTable,
} from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { bannerScheduleLockKey } from '../shared/with-banner-image-url-locks.js';
import {
  BannerConfigurationNotFoundError,
  BannerConfigurationHasScheduleError,
} from './configuration.errors.js';
import { getPlacementSummary } from './get-placement-summary.js';
import { assertBannerConfigurationImageCount } from './image-count-bounds-for.js';

export async function setDefaultBannerConfiguration(
  deps: CmsDeps,
  id: string,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const placement = await deps.drizzle.db.transaction(async (tx) => {
    const initialConfig = findOneOrThrow(
      await tx.select().from(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id)),
      new BannerConfigurationNotFoundError(id),
    );
    return withAdvisoryXactLock(tx, bannerScheduleLockKey(initialConfig.placement), async () => {
      const config = findOneOrThrow(
        await tx.select().from(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id)),
        new BannerConfigurationNotFoundError(id),
      );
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
    });
  });

  await invalidate(deps.cache, publicBannerCacheEpochKey(placement));
  deps.events.emit('cms.banner.configuration.set_default', {
    bannerConfigurationId: id,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return getPlacementSummary(deps, placement);
}
