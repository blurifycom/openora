import * as z from 'zod';
import {
  GameTagSummarySchema,
  TimestampSchema,
  GameTagVisibilitySchema,
  GameTagMetadataSchema,
  UuidSchema,
  GameTagTypeSchema,
} from '@openora/core/contracts';
import { CatalogQueryBaseSchema } from './shared.js';

export const GameTagDetailSchema = GameTagSummarySchema.extend({
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type GameTagDetail = z.infer<typeof GameTagDetailSchema>;

/** @alias */
export const GameTagSchema = GameTagDetailSchema;

export const CreateGameTagInputSchema = z.object({
  name: z.string().trim().min(1).max(128),
  visibility: GameTagVisibilitySchema.default('invisible'),
  metadata: GameTagMetadataSchema.nullable().optional(),
});

export type CreateGameTagInput = z.infer<typeof CreateGameTagInputSchema>;

export const UpdateGameTagInputSchema = z.object({
  id: UuidSchema,
  name: z.string().trim().min(1).max(128).optional(),
  visibility: GameTagVisibilitySchema.optional(),
  metadata: GameTagMetadataSchema.nullable().optional(),
});

export type UpdateGameTagInput = z.infer<typeof UpdateGameTagInputSchema>;

export const ListAdminTagsInputSchema = CatalogQueryBaseSchema.extend({
  type: GameTagTypeSchema.optional(),
  visibility: GameTagVisibilitySchema.optional(),
});

export type ListAdminTagsInput = z.infer<typeof ListAdminTagsInputSchema>;
