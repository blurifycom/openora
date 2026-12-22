import { oc } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema, TimestampSchema, IdInputSchema } from '@openora/core/contracts';

export const DEFAULT_LOCALE = 'default';

function isSafeInternalBannerPath(value: string): boolean {
  return /^\/(?![\\/])/.test(value) && !/[\t\n\r]/.test(value);
}

function isSafeExternalBannerUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export const BannerLinkUrlSchema = z
  .string()
  .min(1)
  .refine((value) => isSafeInternalBannerPath(value) || isSafeExternalBannerUrl(value), {
    message:
      'linkUrl must be an internal path starting with a single "/" (not "//" or "/\\") or a well-formed http(s) URL',
  });

export const BannerImageSizeBytesSchema = z.number().int().nonnegative().max(2_147_483_647);

export const BannerImageSchema = z.object({
  id: UuidSchema,
  bannerConfigurationId: UuidSchema,
  sortOrder: z.number().int().min(0),
  locale: z.string(),
  desktopImageUrl: z.string(),
  mobileImageUrl: z.string(),
  linkUrl: z.string().nullable(),
  desktopImageSizeBytes: BannerImageSizeBytesSchema.nullable(),
  mobileImageSizeBytes: BannerImageSizeBytesSchema.nullable(),
  createdAt: TimestampSchema,
});

export type BannerImage = z.infer<typeof BannerImageSchema>;

export const SetBannerImageInputSchema = z.object({
  bannerConfigurationId: UuidSchema,
  sortOrder: z.number().int().min(0),
  locale: z.string().optional(),
  desktopImageUrl: z.string(),
  mobileImageUrl: z.string(),
  linkUrl: BannerLinkUrlSchema.nullable().optional(),
  desktopImageSizeBytes: BannerImageSizeBytesSchema.nullable().optional(),
  mobileImageSizeBytes: BannerImageSizeBytesSchema.nullable().optional(),
});

export type SetBannerImageInput = z.infer<typeof SetBannerImageInputSchema>;

export const ReorderBannerSlotsInputSchema = IdInputSchema.extend({
  slotImageIds: z.array(UuidSchema).min(2).max(100),
});

export type ReorderBannerSlotsInput = z.infer<typeof ReorderBannerSlotsInputSchema>;

export const DeleteBannerImageInputSchema = IdInputSchema;

export const imageContract = {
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
};
