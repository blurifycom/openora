import { implement } from '@orpc/server';
import { AdminGuard, mapErrors, type OssContext } from '@openora/core/server';
import { cmsContract } from '../contract/index.js';
import { PageNotFoundError } from '../service/page/page.errors.js';
import {
  BannerConfigurationNotFoundError,
  BannerConfigurationIsDefaultError,
  BannerConfigurationImageCountError,
  BannerConfigurationHasScheduleError,
  BannerPlacementHasScheduleError,
} from '../service/configuration/configuration.errors.js';
import {
  BannerImageNotFoundError,
  BannerImageHostNotAllowedError,
  BannerSlotLimitError,
  BannerSlotOrderConflictError,
} from '../service/image/image.errors.js';
import {
  BannerScheduleNotFoundError,
  BannerScheduleInvalidRangeError,
  BannerScheduleExpiredError,
  DefaultBannerCannotBeScheduledError,
  BannerScheduleExtensionError,
  BannerScheduleOverlapError,
} from '../service/schedule/schedule.errors.js';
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
import { type CmsDeps } from '../service/shared/deps.js';

export function createCmsRouter(cms: CmsDeps, adminGuard: AdminGuard) {
  const os = implement(cmsContract).$context<OssContext>();

  return os.router({
    listPages: os.listPages.handler(() => listPages(cms)),

    getPage: os.getPage.handler(({ input }) =>
      mapErrors({ NOT_FOUND: PageNotFoundError }, () => getPage(cms, input.slug)),
    ),

    createPage: os.createPage.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'create');
      return createPage(cms, input, userId, { ip, userAgent });
    }),

    updatePage: os.updatePage.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'update');
      return mapErrors({ NOT_FOUND: PageNotFoundError }, () =>
        updatePage(cms, input, userId, { ip, userAgent }),
      );
    }),

    deletePage: os.deletePage.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'delete');
      return mapErrors({ NOT_FOUND: PageNotFoundError }, () =>
        deletePage(cms, input.id, userId, { ip, userAgent }),
      );
    }),

    listBannerPlacements: os.listBannerPlacements.handler(async ({ context }) => {
      await adminGuard.assert(context, 'content', 'update');
      return listBannerPlacements(cms);
    }),

    listBannerConfigurationsByPlacement: os.listBannerConfigurationsByPlacement.handler(
      async ({ input, context }) => {
        await adminGuard.assert(context, 'content', 'update');
        return listBannerConfigurationsByPlacement(cms, input.placement);
      },
    ),

    unsetDefaultBannerConfiguration: os.unsetDefaultBannerConfiguration.handler(
      async ({ input, context }) => {
        const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'publish');
        return mapErrors({ CONFLICT: BannerPlacementHasScheduleError }, () =>
          unsetDefaultBannerConfiguration(cms, input.placement, userId, { ip, userAgent }),
        );
      },
    ),

    getBannerConfiguration: os.getBannerConfiguration.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'content', 'update');
      return mapErrors({ NOT_FOUND: BannerConfigurationNotFoundError }, () =>
        getBannerConfiguration(cms, input.id),
      );
    }),

    createBannerConfiguration: os.createBannerConfiguration.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'create');
      if (input.reuseExisting) {
        await adminGuard.assert(context, 'content', 'update');
      }
      return createBannerConfiguration(cms, input, userId, { ip, userAgent });
    }),

    deleteBannerConfiguration: os.deleteBannerConfiguration.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'delete');
      await mapErrors(
        {
          NOT_FOUND: BannerConfigurationNotFoundError,
          CONFLICT: [BannerConfigurationIsDefaultError, BannerConfigurationHasScheduleError],
        },
        () => deleteBannerConfiguration(cms, input.id, userId, { ip, userAgent }),
      );
      return { success: true as const };
    }),

    setDefaultBannerConfiguration: os.setDefaultBannerConfiguration.handler(
      async ({ input, context }) => {
        const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'publish');
        return mapErrors(
          {
            NOT_FOUND: BannerConfigurationNotFoundError,
            CONFLICT: [BannerConfigurationImageCountError, BannerConfigurationHasScheduleError],
          },
          () => setDefaultBannerConfiguration(cms, input.id, userId, { ip, userAgent }),
        );
      },
    ),

    setBannerImage: os.setBannerImage.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'update');
      return mapErrors(
        {
          NOT_FOUND: BannerConfigurationNotFoundError,
          BAD_REQUEST: [BannerImageHostNotAllowedError, BannerSlotLimitError],
        },
        () => setBannerImage(cms, input, userId, { ip, userAgent }),
      );
    }),

    reorderBannerSlots: os.reorderBannerSlots.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'update');
      return mapErrors(
        { NOT_FOUND: BannerConfigurationNotFoundError, CONFLICT: BannerSlotOrderConflictError },
        () => reorderBannerSlots(cms, input, userId, { ip, userAgent }),
      );
    }),

    deleteBannerImage: os.deleteBannerImage.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'update');
      await mapErrors({ NOT_FOUND: BannerImageNotFoundError }, () =>
        deleteBannerImage(cms, input.id, userId, { ip, userAgent }),
      );
      return { success: true as const };
    }),

    getPublicBanner: os.getPublicBanner.handler(({ input }) =>
      getPublicBanner(cms, input.placement, input.locale),
    ),

    createBannerSchedule: os.createBannerSchedule.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'publish');
      return mapErrors(
        {
          NOT_FOUND: BannerConfigurationNotFoundError,
          CONFLICT: [
            DefaultBannerCannotBeScheduledError,
            BannerConfigurationHasScheduleError,
            BannerScheduleOverlapError,
            BannerConfigurationImageCountError,
          ],
          BAD_REQUEST: BannerScheduleInvalidRangeError,
        },
        () =>
          createBannerSchedule(
            cms,
            input.id,
            { startsAt: input.startsAt, endsAt: input.endsAt },
            userId,
            { ip, userAgent },
          ),
      );
    }),

    updateBannerScheduleEnd: os.updateBannerScheduleEnd.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'content', 'publish');
      return mapErrors(
        {
          NOT_FOUND: [BannerConfigurationNotFoundError, BannerScheduleNotFoundError],
          CONFLICT: [BannerScheduleOverlapError, BannerScheduleExpiredError],
          BAD_REQUEST: [BannerScheduleInvalidRangeError, BannerScheduleExtensionError],
        },
        () =>
          updateBannerScheduleEnd(cms, input.id, { endsAt: input.endsAt }, userId, {
            ip,
            userAgent,
          }),
      );
    }),

    listBannerSchedulesByPlacement: os.listBannerSchedulesByPlacement.handler(
      async ({ input, context }) => {
        await adminGuard.assert(context, 'content', 'update');
        return listBannerSchedulesByPlacement(cms, input.placement);
      },
    ),
  });
}
