import { type implementContract, requireAdmin, type AdminGuard } from '@openora/core/server';
import type { cmsContract } from '../contract/index.js';
import { createBannerSchedule } from '../service/schedule/create-banner-schedule.js';
import { updateBannerScheduleEnd } from '../service/schedule/update-banner-schedule-end.js';
import { listBannerSchedulesByPlacement } from '../service/schedule/list-banner-schedules-by-placement.js';
import type { CmsDeps } from '../service/shared/deps.js';

export function scheduleRouter(
  os: ReturnType<typeof implementContract<typeof cmsContract>>,
  deps: CmsDeps,
  adminGuard: AdminGuard,
) {
  const canUpdate = requireAdmin(adminGuard, 'content', 'update');
  const canPublish = requireAdmin(adminGuard, 'content', 'publish');

  return {
    createBannerSchedule: os.createBannerSchedule
      .use(canPublish)
      .handler(({ input, context: { admin } }) => createBannerSchedule(deps, input, admin)),

    updateBannerScheduleEnd: os.updateBannerScheduleEnd
      .use(canPublish)
      .handler(({ input, context: { admin } }) => updateBannerScheduleEnd(deps, input, admin)),

    listBannerSchedulesByPlacement: os.listBannerSchedulesByPlacement
      .use(canUpdate)
      .handler(({ input }) => listBannerSchedulesByPlacement(deps, input.placement)),
  };
}
