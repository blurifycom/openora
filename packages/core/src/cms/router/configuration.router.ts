import { type implementContract, requireAdmin, type AdminGuard } from '@openora/core/server';
import type { cmsContract } from '../contract/index.js';
import { listBannerPlacements } from '../service/configuration/list-banner-placements.js';
import { listBannerConfigurationsByPlacement } from '../service/configuration/list-banner-configurations-by-placement.js';
import { unsetDefaultBannerConfiguration } from '../service/configuration/unset-default-banner-configuration.js';
import { getBannerConfiguration } from '../service/configuration/get-banner-configuration.js';
import { createBannerConfiguration } from '../service/configuration/create-banner-configuration.js';
import { deleteBannerConfiguration } from '../service/configuration/delete-banner-configuration.js';
import { setDefaultBannerConfiguration } from '../service/configuration/set-default-banner-configuration.js';
import { getPublicBanner } from '../service/configuration/get-public-banner.js';
import type { CmsDeps } from '../service/shared/deps.js';

export function configurationRouter(
  os: ReturnType<typeof implementContract<typeof cmsContract>>,
  deps: CmsDeps,
  adminGuard: AdminGuard,
) {
  const canUpdate = requireAdmin(adminGuard, 'content', 'update');
  const canDelete = requireAdmin(adminGuard, 'content', 'delete');
  const canPublish = requireAdmin(adminGuard, 'content', 'publish');

  return {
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

    getPublicBanner: os.getPublicBanner.handler(({ input }) =>
      getPublicBanner(deps, input.placement, input.locale),
    ),
  };
}
