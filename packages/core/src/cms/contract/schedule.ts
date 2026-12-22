import { oc } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema, TimestampSchema } from '@openora/core/contracts';
import { BannerConfigurationSummarySchema } from './configuration.js';

export const BannerScheduleSchema = z.object({
  id: UuidSchema,
  bannerConfigurationId: UuidSchema,
  startsAt: TimestampSchema,
  endsAt: TimestampSchema,
  createdBy: UuidSchema,
  createdAt: TimestampSchema,
});

export type BannerSchedule = z.infer<typeof BannerScheduleSchema>;

export const BannerScheduleWithConfigurationSchema = BannerScheduleSchema.extend({
  configuration: BannerConfigurationSummarySchema,
});

export type BannerScheduleWithConfiguration = z.infer<typeof BannerScheduleWithConfigurationSchema>;

export const CreateBannerScheduleInputSchema = z.object({
  id: UuidSchema,
  startsAt: TimestampSchema,
  endsAt: TimestampSchema,
});

export type CreateBannerScheduleInput = z.infer<typeof CreateBannerScheduleInputSchema>;

export const UpdateBannerScheduleEndInputSchema = z.object({
  id: UuidSchema,
  endsAt: TimestampSchema,
});

export type UpdateBannerScheduleEndInput = z.infer<typeof UpdateBannerScheduleEndInputSchema>;

export const ListBannerSchedulesByPlacementInputSchema = z.object({
  placement: z.string(),
});

export type ListBannerSchedulesByPlacementInput = z.infer<
  typeof ListBannerSchedulesByPlacementInputSchema
>;

export const scheduleContract = {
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
