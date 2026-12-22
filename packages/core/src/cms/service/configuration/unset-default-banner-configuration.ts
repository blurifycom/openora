import { eq, and, gt } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock, invalidate } from '@openora/core/server';
import {
  bannerSchedule as bannerScheduleTable,
  bannerConfiguration as bannerConfigurationTable,
} from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { bannerScheduleLockKey } from '../shared/with-banner-image-url-locks.js';
import { BannerPlacementHasScheduleError } from './configuration.errors.js';
import { getPlacementSummary } from './get-placement-summary.js';

export async function unsetDefaultBannerConfiguration(
  deps: CmsDeps,
  placement: string,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const previousBannerConfigurationId = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, bannerScheduleLockKey(placement), async () => {
      const [schedule] = await tx
        .select({ id: bannerScheduleTable.id })
        .from(bannerScheduleTable)
        .innerJoin(
          bannerConfigurationTable,
          eq(bannerScheduleTable.bannerConfigurationId, bannerConfigurationTable.id),
        )
        .where(
          and(
            eq(bannerConfigurationTable.placement, placement),
            gt(bannerScheduleTable.endsAt, new Date()),
          ),
        )
        .limit(1);
      if (schedule) {
        throw new BannerPlacementHasScheduleError();
      }

      const [current] = await tx
        .select()
        .from(bannerConfigurationTable)
        .where(
          and(
            eq(bannerConfigurationTable.placement, placement),
            eq(bannerConfigurationTable.isDefault, true),
          ),
        );
      if (!current) {
        return null;
      }
      await tx
        .update(bannerConfigurationTable)
        .set({ isDefault: false })
        .where(eq(bannerConfigurationTable.id, current.id));
      return current.id;
    }),
  );

  await invalidate(deps.cache, publicBannerCacheEpochKey(placement));
  deps.events.emit('cms.banner.configuration.unset_default', {
    placement,
    previousBannerConfigurationId,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return getPlacementSummary(deps, placement);
}
