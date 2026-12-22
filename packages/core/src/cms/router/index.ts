import { implementContract, requireAdmin, type AdminGuard } from '@openora/core/server';
import { cmsContract } from '../contract/index.js';
import { listPages } from '../service/page/list-pages.js';
import { getPage } from '../service/page/get-page.js';
import { createPage } from '../service/page/create-page.js';
import { updatePage } from '../service/page/update-page.js';
import { deletePage } from '../service/page/delete-page.js';
import { listBannerPlacements } from '../service/configuration/list-banner-placements.js';
import { listBannerConfigurationsByPlacement } from '../service/configuration/list-banner-configurations-by-placement.js';
import { unsetDefaultBannerConfiguration } from '../service/configuration/unset-default-banner-configuration.js';
import { getBannerConfiguration } from '../service/configuration/get-banner-configuration.js';
import { createBannerConfiguration } from '../service/configuration/create-banner-configuration.js';
import { deleteBannerConfiguration } from '../service/configuration/delete-banner-configuration.js';
import { setDefaultBannerConfiguration } from '../service/configuration/set-default-banner-configuration.js';
import { setBannerImage } from '../service/image/set-banner-image.js';
import { reorderBannerSlots } from '../service/image/reorder-banner-slots.js';
import { deleteBannerImage } from '../service/image/delete-banner-image.js';
import { getPublicBanner } from '../service/configuration/get-public-banner.js';
import { createBannerSchedule } from '../service/schedule/create-banner-schedule.js';
import { updateBannerScheduleEnd } from '../service/schedule/update-banner-schedule-end.js';
import { listBannerSchedulesByPlacement } from '../service/schedule/list-banner-schedules-by-placement.js';
import type { CmsDeps } from '../service/shared/deps.js';

export function createCmsRouter(deps: CmsDeps, adminGuard: AdminGuard) {
  const os = implementContract(cmsContract);
  const canCreate = requireAdmin(adminGuard, 'content', 'create');
  const canUpdate = requireAdmin(adminGuard, 'content', 'update');
  const canDelete = requireAdmin(adminGuard, 'content', 'delete');
  const canPublish = requireAdmin(adminGuard, 'content', 'publish');

  return os.router({
    listPages: os.listPages.handler(() => listPages(deps)),

    getPage: os.getPage.handler(({ input }) => getPage(deps, input.slug)),

    createPage: os.createPage
      .use(canCreate)
      .handler(({ input, context: { admin } }) => createPage(deps, input, admin)),

    updatePage: os.updatePage
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => updatePage(deps, input, admin)),

    deletePage: os.deletePage
      .use(canDelete)
      .handler(({ input, context: { admin } }) => deletePage(deps, input.id, admin)),

    listBannerPlacements: os.listBannerPlacements
      .use(canUpdate)
      .handler(() => listBannerPlacements(deps)),

    listBannerConfigurationsByPlacement: os.listBannerConfigurationsByPlacement
      .use(canUpdate)
      .handler(({ input }) => listBannerConfigurationsByPlacement(deps, input.placement)),

    unsetDefaultBannerConfiguration: os.unsetDefaultBannerConfiguration
      .use(canPublish)
      .handler(({ input, context: { admin } }) =>
        unsetDefaultBannerConfiguration(deps, input.placement, admin),
      ),

    getBannerConfiguration: os.getBannerConfiguration
      .use(canUpdate)
      .handler(({ input }) => getBannerConfiguration(deps, input.id)),

    createBannerConfiguration: os.createBannerConfiguration.handler(async ({ input, context }) => {
      const admin = await adminGuard.assert(context, 'content', 'create');
      if (input.reuseExisting) {
        await adminGuard.assert(context, 'content', 'update');
      }
      return createBannerConfiguration(deps, input, admin);
    }),

    deleteBannerConfiguration: os.deleteBannerConfiguration
      .use(canDelete)
      .handler(({ input, context: { admin } }) => deleteBannerConfiguration(deps, input.id, admin)),

    setDefaultBannerConfiguration: os.setDefaultBannerConfiguration
      .use(canPublish)
      .handler(({ input, context: { admin } }) =>
        setDefaultBannerConfiguration(deps, input.id, admin),
      ),

    setBannerImage: os.setBannerImage
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => setBannerImage(deps, input, admin)),

    reorderBannerSlots: os.reorderBannerSlots
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => reorderBannerSlots(deps, input, admin)),

    deleteBannerImage: os.deleteBannerImage
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => deleteBannerImage(deps, input.id, admin)),

    getPublicBanner: os.getPublicBanner.handler(({ input }) =>
      getPublicBanner(deps, input.placement, input.locale),
    ),

    createBannerSchedule: os.createBannerSchedule
      .use(canPublish)
      .handler(({ input, context: { admin } }) => createBannerSchedule(deps, input, admin)),

    updateBannerScheduleEnd: os.updateBannerScheduleEnd
      .use(canPublish)
      .handler(({ input, context: { admin } }) => updateBannerScheduleEnd(deps, input, admin)),

    listBannerSchedulesByPlacement: os.listBannerSchedulesByPlacement
      .use(canUpdate)
      .handler(({ input }) => listBannerSchedulesByPlacement(deps, input.placement)),
  });
}
