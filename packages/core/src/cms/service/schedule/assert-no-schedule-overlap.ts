import { eq, and, ne, gt, lt } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  bannerSchedule as bannerScheduleTable,
  bannerConfiguration as bannerConfigurationTable,
} from '../../schema/index.js';
import { BannerScheduleOverlapError } from './schedule.errors.js';

export async function assertNoScheduleOverlap(
  tx: DrizzleTx,
  placement: string,
  excludeBannerConfigurationId: Uuid,
  range: { startsAt: Date; endsAt: Date },
) {
  const [conflict] = await tx
    .select({ startsAt: bannerScheduleTable.startsAt, endsAt: bannerScheduleTable.endsAt })
    .from(bannerScheduleTable)
    .innerJoin(
      bannerConfigurationTable,
      eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
    )
    .where(
      and(
        eq(bannerConfigurationTable.placement, placement),
        ne(bannerScheduleTable.bannerConfigurationId, excludeBannerConfigurationId),
        gt(bannerScheduleTable.endsAt, range.startsAt),
        lt(bannerScheduleTable.startsAt, range.endsAt),
      ),
    )
    .limit(1);
  if (conflict) {
    throw new BannerScheduleOverlapError(conflict.startsAt, conflict.endsAt);
  }
}
