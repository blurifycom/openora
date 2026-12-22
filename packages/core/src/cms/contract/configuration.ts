import * as z from 'zod';
import { UuidSchema, TimestampSchema, IdInputSchema } from '@openora/core/contracts';
import { BannerImageSchema, BannerImageSizeBytesSchema } from './image.js';
import { BannerLayoutSchema } from './shared.js';

export const BannerConfigurationSchema = z.object({
  id: UuidSchema,
  placement: z.string(),
  layout: BannerLayoutSchema,
  isDefault: z.boolean(),
  createdBy: UuidSchema,
  createdAt: TimestampSchema,
  imageCountBounds: z.object({ min: z.number().int(), max: z.number().int() }),
  images: z.array(BannerImageSchema),
});

export type BannerConfiguration = z.infer<typeof BannerConfigurationSchema>;

export const BannerConfigurationSummarySchema = BannerConfigurationSchema.omit({
  images: true,
}).extend({
  imageCount: z.number().int().min(0),
  slotCount: z.number().int().min(0).optional(),
});

export type BannerConfigurationSummary = z.infer<typeof BannerConfigurationSummarySchema>;

export const BannerPlacementSummarySchema = z.object({
  placement: z.string(),
  defaultConfigurationId: UuidSchema.nullable(),
  defaultConfiguration: BannerConfigurationSchema.nullable(),
  scheduledConfiguration: z
    .object({
      id: UuidSchema,
      layout: BannerLayoutSchema,
      slotCount: z.number().int().min(0),
    })
    .nullable()
    .optional(),
  updatedAt: TimestampSchema,
});

export type BannerPlacementSummary = z.infer<typeof BannerPlacementSummarySchema>;

export const PublicBannerSlotSchema = z.object({
  sortOrder: z.number().int(),
  desktopImageUrl: z.string(),
  mobileImageUrl: z.string(),
  linkUrl: z.string().nullable(),
  desktopImageSizeBytes: BannerImageSizeBytesSchema.nullable(),
  mobileImageSizeBytes: BannerImageSizeBytesSchema.nullable(),
});

export type PublicBannerSlot = z.infer<typeof PublicBannerSlotSchema>;

export const PublicBannerSchema = z.object({
  placement: z.string(),
  layout: BannerLayoutSchema,
  slots: z.array(PublicBannerSlotSchema),
});

export type PublicBanner = z.infer<typeof PublicBannerSchema>;

export const CreateBannerConfigurationInputSchema = z.object({
  placement: z.string(),
  layout: BannerLayoutSchema,
  reuseExisting: z.boolean().optional(),
});

export type CreateBannerConfigurationInput = z.infer<typeof CreateBannerConfigurationInputSchema>;

export const ListBannerConfigurationsInputSchema = z.object({
  placement: z.string(),
});

export type ListBannerConfigurationsInput = z.infer<typeof ListBannerConfigurationsInputSchema>;

export const GetBannerConfigurationInputSchema = IdInputSchema;

export const DeleteBannerConfigurationInputSchema = IdInputSchema;

export const SetDefaultBannerConfigurationInputSchema = IdInputSchema;

export const UnsetDefaultBannerConfigurationInputSchema = z.object({
  placement: z.string(),
});

export type UnsetDefaultBannerConfigurationInput = z.infer<
  typeof UnsetDefaultBannerConfigurationInputSchema
>;

export const GetPublicBannerInputSchema = z.object({
  placement: z.string(),
  locale: z.string().optional(),
});

export type GetPublicBannerInput = z.infer<typeof GetPublicBannerInputSchema>;
