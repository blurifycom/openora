import * as z from 'zod';
import { oc } from '@orpc/contract';
import { UuidSchema, IdInputSchema } from '@openora/core/contracts';
import {
  BannerPlacementSummarySchema,
  ListBannerConfigurationsInputSchema,
  BannerConfigurationSummarySchema,
  UnsetDefaultBannerConfigurationInputSchema,
  GetBannerConfigurationInputSchema,
  BannerConfigurationSchema,
  CreateBannerConfigurationInputSchema,
  DeleteBannerConfigurationInputSchema,
  SetDefaultBannerConfigurationInputSchema,
  GetPublicBannerInputSchema,
  PublicBannerSchema,
} from './configuration.js';
import {
  SetBannerImageInputSchema,
  BannerImageSchema,
  ReorderBannerSlotsInputSchema,
  DeleteBannerImageInputSchema,
} from './image.js';
import { PageSchema } from './page.js';
import {
  CreateBannerScheduleInputSchema,
  BannerScheduleSchema,
  UpdateBannerScheduleEndInputSchema,
  ListBannerSchedulesByPlacementInputSchema,
  BannerScheduleWithConfigurationSchema,
} from './schedule.js';

export * from './shared.js';

export { BANNER_IMAGE_COUNT_BOUNDS } from '@openora/core/contracts';

export const cmsContract = {
  listPages: oc
    .route({ method: 'GET', path: '/cms/pages' })
    .output(z.array(PageSchema.omit({ content: true }))),

  getPage: oc
    .route({ method: 'GET', path: '/cms/pages/{slug}' })
    .input(z.object({ slug: z.string() }))
    .output(PageSchema),

  createPage: oc
    .route({ method: 'POST', path: '/cms/pages' })
    .input(
      z.object({
        slug: z.string(),
        title: z.string(),
        content: z.unknown().optional(),
        publishedAt: z.string().optional(),
      }),
    )
    .output(PageSchema),

  updatePage: oc
    .route({ method: 'PUT', path: '/cms/pages/{id}' })
    .input(
      z.object({
        id: UuidSchema,
        slug: z.string().optional(),
        title: z.string().optional(),
        content: z.unknown().optional(),
        publishedAt: z.string().nullable().optional(),
      }),
    )
    .output(PageSchema),

  deletePage: oc
    .route({ method: 'DELETE', path: '/cms/pages/{id}' })
    .input(IdInputSchema)
    .output(z.object({ success: z.literal(true) })),

  listBannerPlacements: oc
    .route({ method: 'GET', path: '/cms/banner-placements' })
    .output(z.array(BannerPlacementSummarySchema)),

  listBannerConfigurationsByPlacement: oc
    .route({ method: 'GET', path: '/cms/banner-placements/{placement}/configurations' })
    .input(ListBannerConfigurationsInputSchema)
    .output(z.array(BannerConfigurationSummarySchema)),

  unsetDefaultBannerConfiguration: oc
    .route({ method: 'POST', path: '/cms/banner-placements/{placement}/unset-default' })
    .input(UnsetDefaultBannerConfigurationInputSchema)
    .output(BannerPlacementSummarySchema),

  getBannerConfiguration: oc
    .route({ method: 'GET', path: '/cms/banner-configurations/{id}' })
    .input(GetBannerConfigurationInputSchema)
    .output(BannerConfigurationSchema),

  createBannerConfiguration: oc
    .route({ method: 'POST', path: '/cms/banner-configurations' })
    .input(CreateBannerConfigurationInputSchema)
    .output(BannerConfigurationSchema),

  deleteBannerConfiguration: oc
    .route({ method: 'DELETE', path: '/cms/banner-configurations/{id}' })
    .input(DeleteBannerConfigurationInputSchema)
    .output(z.object({ success: z.literal(true) })),

  setDefaultBannerConfiguration: oc
    .route({ method: 'POST', path: '/cms/banner-configurations/{id}/set-default' })
    .input(SetDefaultBannerConfigurationInputSchema)
    .output(BannerPlacementSummarySchema),

  setBannerImage: oc
    .route({ method: 'PUT', path: '/cms/banner-images' })
    .input(SetBannerImageInputSchema)
    .output(BannerImageSchema),

  reorderBannerSlots: oc
    .route({ method: 'PUT', path: '/cms/banner-configurations/{id}/slot-order' })
    .input(ReorderBannerSlotsInputSchema)
    .output(z.object({ success: z.literal(true) })),
  deleteBannerImage: oc
    .route({ method: 'DELETE', path: '/cms/banner-images/{id}' })
    .input(DeleteBannerImageInputSchema)
    .output(z.object({ success: z.literal(true) })),

  getPublicBanner: oc
    .route({ method: 'GET', path: '/cms/banners/{placement}' })
    .input(GetPublicBannerInputSchema)
    .output(PublicBannerSchema.nullable()),

  createBannerSchedule: oc
    .route({ method: 'POST', path: '/cms/banner-configurations/{id}/schedule' })
    .input(CreateBannerScheduleInputSchema)
    .output(BannerScheduleSchema),

  updateBannerScheduleEnd: oc
    .route({ method: 'PUT', path: '/cms/banner-configurations/{id}/schedule' })
    .input(UpdateBannerScheduleEndInputSchema)
    .output(BannerScheduleSchema),

  listBannerSchedulesByPlacement: oc
    .route({ method: 'GET', path: '/cms/banner-placements/{placement}/schedules' })
    .input(ListBannerSchedulesByPlacementInputSchema)
    .output(z.array(BannerScheduleWithConfigurationSchema)),
};

export * from './agent-tools.js';
export * from './page.js';
export * from './image.js';
export * from './configuration.js';
export * from './schedule.js';
