import * as z from 'zod';
import { UuidSchema, TimestampSchema } from '@openora/core/contracts';

export const PageSchema = z.object({
  id: UuidSchema,
  slug: z.string(),
  title: z.string(),
  content: z.unknown(),
  publishedAt: z.string().nullable(),
  createdAt: TimestampSchema,
});

export type Page = z.infer<typeof PageSchema>;
