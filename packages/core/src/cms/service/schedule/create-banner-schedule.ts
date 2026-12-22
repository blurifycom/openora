import { eq, and } from 'drizzle-orm';
import { findOneOrThrow, invalidate, type AdminCaller } from '@openora/core/server';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerSchedule as bannerScheduleTable,
} from '../../schema/index.js';
import {
  BannerConfigurationNotFoundError,
  BannerConfigurationHasScheduleError,
} from '../configuration/configuration.errors.js';
import { assertBannerConfigurationImageCount } from '../configuration/image-count-bounds-for.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { assertNoScheduleOverlap } from './assert-no-schedule-overlap.js';
import {
  DefaultBannerCannotBeScheduledError,
  BannerScheduleInvalidRangeError,
} from './schedule.errors.js';
import { toBannerSchedule, toScheduleEvent } from './schedule.mappers.js';
import { withPlacementScheduleLock } from '../configuration/find-banner-configuration.js';
import type { CreateBannerScheduleInput } from '../../contract/index.js';
import { actorFields } from '../shared/actor-fields.js';

export async function createBannerSchedule(
  deps: CmsDeps,
  input: CreateBannerScheduleInput,
  actor: AdminCaller,
) {
  const bannerConfigurationId = input.id;
  const startsAt = new Date(input.startsAt);
  const endsAt = new Date(input.endsAt);

  const { record, placement } = await deps.drizzle.db.transaction((tx) =>
    withPlacementScheduleLock(tx, bannerConfigurationId, async (config) => {
      if (config.isDefault) {
        throw new DefaultBannerCannotBeScheduledError();
      }
      const [defaultConfig] = await tx
        .select({ id: bannerConfigurationTable.id })
        .from(bannerConfigurationTable)
        .where(
          and(
            eq(bannerConfigurationTable.placement, config.placement),
            eq(bannerConfigurationTable.isDefault, true),
          ),
        );
      if (!defaultConfig) {
        throw new BannerConfigurationNotFoundError(config.placement);
      }

      const [existingSchedule] = await tx
        .select({ id: bannerScheduleTable.id })
        .from(bannerScheduleTable)
        .where(eq(bannerScheduleTable.bannerConfigurationId, bannerConfigurationId));
      if (existingSchedule) {
        throw new BannerConfigurationHasScheduleError();
      }

      if (endsAt <= startsAt) {
        throw new BannerScheduleInvalidRangeError('endsAt must be after startsAt');
      }
      if (startsAt <= new Date()) {
        throw new BannerScheduleInvalidRangeError('startsAt must be in the future');
      }
      await assertBannerConfigurationImageCount(deps, tx, config);
      await assertNoScheduleOverlap(tx, config.placement, bannerConfigurationId, {
        startsAt,
        endsAt,
      });

      const inserted = findOneOrThrow(
        await tx
          .insert(bannerScheduleTable)
          .values({ bannerConfigurationId, startsAt, endsAt, createdBy: actor.userId })
          .returning(),
        new BannerConfigurationNotFoundError(bannerConfigurationId),
      );
      return { record: inserted, placement: config.placement };
    }),
  );

  await invalidate(deps.cache, publicBannerCacheEpochKey(placement));
  deps.events.emit('cms.banner.schedule.created', {
    ...toScheduleEvent(record, placement),
    ...actorFields(actor),
  });
  return toBannerSchedule(record);
}
