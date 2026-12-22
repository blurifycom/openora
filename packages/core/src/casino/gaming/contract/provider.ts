import * as z from 'zod';
import {
  GameProviderSummarySchema,
  GameProviderAggregatorMappingSchema,
  TimestampSchema,
  queryArraySchema,
  UuidSchema,
} from '@openora/core/contracts';
import { CatalogFilterSchema, CatalogSlugSchema, CustomImageUrlSchema } from './shared.js';

export const GameProviderDetailSchema = GameProviderSummarySchema.extend({
  aggregatorMappings: z.array(GameProviderAggregatorMappingSchema),
  metadata: z.unknown().nullable(),
  isActive: z.boolean(),
  autoApproveNewGames: z.boolean(),
  pendingReviewCount: z.number().int().nonnegative(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type GameProviderDetail = z.infer<typeof GameProviderDetailSchema>;

/** @alias */
export const GameProviderSchema = GameProviderDetailSchema;

export const ListAdminProvidersInputSchema = CatalogFilterSchema.extend({
  ids: queryArraySchema(UuidSchema, 50).optional(),
});

export type ListAdminProvidersInput = z.infer<typeof ListAdminProvidersInputSchema>;

const ProviderAggregatorMappingsInputSchema = z
  .array(GameProviderAggregatorMappingSchema)
  .max(50)
  .superRefine((mappings, ctx) => {
    const seen = new Set<string>();
    for (const [index, mapping] of mappings.entries()) {
      if (seen.has(mapping.aggregator)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Each aggregator can be mapped only once',
          path: [index, 'aggregator'],
        });
      }
      seen.add(mapping.aggregator);
    }
  });

const ProviderWriteFieldsSchema = z.object({
  slug: CatalogSlugSchema,
  name: z.string().trim().min(1).max(128),
  aggregatorMappings: ProviderAggregatorMappingsInputSchema,
  logoUrl: z.string().trim().min(1).max(512).nullable(),
  metadata: z.unknown().nullable(),
});

export const CreateProviderInputSchema = ProviderWriteFieldsSchema.pick({
  slug: true,
  name: true,
}).extend({
  aggregatorMappings: ProviderAggregatorMappingsInputSchema.optional(),
  logoUrl: ProviderWriteFieldsSchema.shape.logoUrl.optional(),
  metadata: ProviderWriteFieldsSchema.shape.metadata.optional(),
});

export type CreateProviderInput = z.infer<typeof CreateProviderInputSchema>;

export const UpdateProviderInputSchema = ProviderWriteFieldsSchema.partial().extend({
  id: UuidSchema,
  isActive: z.boolean().optional(),
  autoApproveNewGames: z.boolean().optional(),
  customLogoUrl: CustomImageUrlSchema.nullable().optional(),
});

export type UpdateProviderInput = z.infer<typeof UpdateProviderInputSchema>;
