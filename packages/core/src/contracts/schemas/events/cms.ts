import * as z from 'zod';
import { TimestampSchema, UuidSchema } from '../common.js';
import { authContextBase } from './shared.js';

const cmsPageEventBase = z
  .object({ pageId: UuidSchema, actorId: UuidSchema })
  .extend(authContextBase.shape);

const cmsBannerConfigurationEventBase = z
  .object({ bannerConfigurationId: UuidSchema, actorId: UuidSchema })
  .extend(authContextBase.shape);

const cmsBannerImageEventBase = z
  .object({ bannerImageId: UuidSchema, bannerConfigurationId: UuidSchema, actorId: UuidSchema })
  .extend(authContextBase.shape);

const droppedImageUrlsSchema = z.array(z.url()).default([]);

const cmsBannerScheduleEventBase = z
  .object({
    bannerScheduleId: UuidSchema,
    bannerConfigurationId: UuidSchema,
    placement: z.string(),
    startsAt: TimestampSchema,
    endsAt: TimestampSchema,
    actorId: UuidSchema,
  })
  .extend(authContextBase.shape);

const cmsBannerScheduleUpdatedEvent = cmsBannerScheduleEventBase.extend({
  before: z.object({ endsAt: TimestampSchema }),
});

export const cmsEvents = {
  'cms.page.published': authContextBase.extend({ pageId: UuidSchema, slug: z.string() }),
  'cms.page.created': cmsPageEventBase,
  'cms.page.updated': cmsPageEventBase,
  'cms.page.deleted': cmsPageEventBase,
  'cms.banner.configuration.created': cmsBannerConfigurationEventBase,
  'cms.banner.configuration.deleted': cmsBannerConfigurationEventBase.extend({
    droppedImageUrls: droppedImageUrlsSchema,
  }),
  'cms.banner.configuration.set_default': cmsBannerConfigurationEventBase,
  'cms.banner.configuration.unset_default': z
    .object({
      placement: z.string(),
      previousBannerConfigurationId: UuidSchema.nullable(),
      actorId: UuidSchema,
    })
    .extend(authContextBase.shape),
  'cms.banner.image.set': cmsBannerImageEventBase.extend({
    droppedImageUrls: droppedImageUrlsSchema,
  }),
  'cms.banner.image.deleted': cmsBannerImageEventBase.extend({
    droppedImageUrls: droppedImageUrlsSchema,
  }),
  'cms.banner.slots.reordered': cmsBannerConfigurationEventBase.extend({
    changes: z.array(
      z.object({ previous: z.number().int().min(0), next: z.number().int().min(0) }),
    ),
  }),
  'cms.banner.schedule.created': cmsBannerScheduleEventBase,
  'cms.banner.schedule.updated': cmsBannerScheduleUpdatedEvent,
} as const;
