import { eq } from 'drizzle-orm';
import type { Uuid, User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, withAdvisoryXactLock, invalidate } from '@openora/core/server';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerSchedule as bannerScheduleTable,
} from '../../schema/index.js';
import { BannerConfigurationNotFoundError } from '../configuration/configuration.errors.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { bannerScheduleLockKey } from '../shared/with-banner-image-url-locks.js';
import { assertNoScheduleOverlap } from './assert-no-schedule-overlap.js';
import {
  BannerScheduleNotFoundError,
  BannerScheduleInvalidRangeError,
  BannerScheduleExpiredError,
  BannerScheduleExtensionError,
} from './schedule.errors.js';
import { toBannerSchedule } from './schedule.mappers.js';

export async function updateBannerScheduleEnd(
  deps: CmsDeps,
  bannerConfigurationId: Uuid,
  input: { endsAt: string },
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const newEndsAt = new Date(input.endsAt);

  const { record, placement, previousEndsAt } = await deps.drizzle.db.transaction(async (tx) => {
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
    });
  });

  await invalidate(deps.cache, publicBannerCacheEpochKey(placement));
  deps.events.emit('cms.banner.schedule.updated', {
    bannerScheduleId: record.id,
    bannerConfigurationId,
    placement,
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    before: { endsAt: previousEndsAt.toISOString() },
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return toBannerSchedule(record);
}
