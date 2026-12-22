import { oc } from '@orpc/contract';
import { IdInputSchema, UuidSchema, TimestampSchema } from '@openora/core/contracts';
import * as z from 'zod';

export const PageSchema = z.object({
  id: UuidSchema,
  slug: z.string(),
  title: z.string(),
  content: z.unknown(),
  publishedAt: z.string().nullable(),
  createdAt: TimestampSchema,
});

export type Page = z.infer<typeof PageSchema>;

export const pageContract = {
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
};
