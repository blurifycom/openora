import { eq } from 'drizzle-orm';
import { findOneOrThrow, invalidate, type AdminCaller } from '@openora/core/server';
import { bannerSchedule as bannerScheduleTable } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { assertNoScheduleOverlap } from './assert-no-schedule-overlap.js';
import {
  BannerScheduleNotFoundError,
  BannerScheduleInvalidRangeError,
  BannerScheduleExpiredError,
  BannerScheduleExtensionError,
} from './schedule.errors.js';
import { toBannerSchedule, toScheduleEvent } from './schedule.mappers.js';
import { withPlacementScheduleLock } from '../configuration/find-banner-configuration.js';
import type { UpdateBannerScheduleEndInput } from '../../contract/index.js';
import { actorFields } from '../shared/actor-fields.js';

export async function updateBannerScheduleEnd(
  deps: CmsDeps,
  input: UpdateBannerScheduleEndInput,
  actor: AdminCaller,
) {
  const bannerConfigurationId = input.id;
  const newEndsAt = new Date(input.endsAt);

  const { record, placement, previousEndsAt } = await deps.drizzle.db.transaction((tx) =>
    withPlacementScheduleLock(tx, bannerConfigurationId, async (config) => {
      const schedule = findOneOrThrow(
        await tx
          .select()
          .from(bannerScheduleTable)
          .where(eq(bannerScheduleTable.bannerConfigurationId, bannerConfigurationId)),
        new BannerScheduleNotFoundError(bannerConfigurationId),
      );

      if (newEndsAt <= schedule.startsAt) {
        throw new BannerScheduleInvalidRangeError('endsAt must be after startsAt');
      }
      const now = new Date();
      if (schedule.endsAt <= now && newEndsAt > now) {
        throw new BannerScheduleExpiredError();
      }

      if (newEndsAt > schedule.endsAt) {
        throw new BannerScheduleExtensionError();
      }
      await assertNoScheduleOverlap(tx, config.placement, bannerConfigurationId, {
        startsAt: schedule.startsAt,
        endsAt: newEndsAt,
      });

      const updated = findOneOrThrow(
        await tx
          .update(bannerScheduleTable)
          .set({ endsAt: newEndsAt })
          .where(eq(bannerScheduleTable.id, schedule.id))
          .returning(),
        new BannerScheduleNotFoundError(bannerConfigurationId),
      );
      return { record: updated, placement: config.placement, previousEndsAt: schedule.endsAt };
    }),
  );

  await invalidate(deps.cache, publicBannerCacheEpochKey(placement));
  deps.events.emit('cms.banner.schedule.updated', {
    ...toScheduleEvent(record, placement),
    before: { endsAt: previousEndsAt.toISOString() },
    ...actorFields(actor),
  });
  return toBannerSchedule(record);
}
