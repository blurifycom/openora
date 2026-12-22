import { eq, and } from 'drizzle-orm';
import type { Uuid, User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, withAdvisoryXactLock, invalidate } from '@openora/core/server';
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
import { bannerScheduleLockKey } from '../shared/with-banner-image-url-locks.js';
import { assertNoScheduleOverlap } from './assert-no-schedule-overlap.js';
import {
  DefaultBannerCannotBeScheduledError,
  BannerScheduleInvalidRangeError,
} from './schedule.errors.js';
import { toBannerSchedule } from './schedule.mappers.js';

export async function createBannerSchedule(
  deps: CmsDeps,
  bannerConfigurationId: Uuid,
  input: { startsAt: string; endsAt: string },
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const startsAt = new Date(input.startsAt);
  const endsAt = new Date(input.endsAt);

  const { record, placement } = await deps.drizzle.db.transaction(async (tx) => {
    const initialConfig = findOneOrThrow(
      await tx
        .select()
        .from(bannerConfigurationTable)
        .where(eq(bannerConfigurationTable.id, bannerConfigurationId)),
      new BannerConfigurationNotFoundError(bannerConfigurationId),
    );
    return withAdvisoryXactLock(tx, bannerScheduleLockKey(initialConfig.placement), async () => {
      const config = findOneOrThrow(
        await tx
          .select()
          .from(bannerConfigurationTable)
          .where(eq(bannerConfigurationTable.id, bannerConfigurationId)),
        new BannerConfigurationNotFoundError(bannerConfigurationId),
      );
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
          .values({ bannerConfigurationId, startsAt, endsAt, createdBy: actorId })
          .returning(),
        new BannerConfigurationNotFoundError(bannerConfigurationId),
      );
      return { record: inserted, placement: config.placement };
    });
  });

  await invalidate(deps.cache, publicBannerCacheEpochKey(placement));
  deps.events.emit('cms.banner.schedule.created', {
    bannerScheduleId: record.id,
    bannerConfigurationId,
    placement,
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return toBannerSchedule(record);
}
