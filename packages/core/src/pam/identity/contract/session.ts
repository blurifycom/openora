import * as z from 'zod';
import { TimestampSchema, UuidSchema, IdentitySuccessSchema } from '@openora/core/contracts';
import { oc, eventIterator } from '@orpc/contract';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';

export const SessionSchema = z.object({
  token: z.string(),
  expiresAt: TimestampSchema,
});

export const SessionItemSchema = z.object({
  id: UuidSchema,
  expiresAt: TimestampSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  lastSeenAt: TimestampSchema.nullable(),
  ipAddress: z.string().nullable().optional(),
  userAgent: z.string().nullable().optional(),
  deviceLabel: z.string(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  current: z.boolean(),
});

export type SessionItem = z.infer<typeof SessionItemSchema>;

export const ActiveSessionItemSchema = SessionItemSchema.extend({
  userId: UuidSchema,
  email: z.email(),
  role: z.string(),
});

export type ActiveSessionItem = z.infer<typeof ActiveSessionItemSchema>;

export const SESSION_SORT_BY_VALUES = ['createdAt', 'expiresAt', 'updatedAt'] as const;

export const SessionSortBySchema = z.enum(SESSION_SORT_BY_VALUES).default('createdAt');

export type SessionSortBy = z.infer<typeof SessionSortBySchema>;

export const sessionContract = {
  streamSession: oc
    .route({ method: 'GET', path: '/identity/session/stream' })
    .output(
      eventIterator(
        z.discriminatedUnion('type', [
          z.object({ type: z.literal('revoked') }),
          z.object({ type: z.literal('unlocked') }),
        ]),
      ),
    ),

  sessions: {
    list: oc
      .route({ method: 'GET', path: '/identity/sessions' })
      .input(
        PageQuerySchema.extend({
          userId: UuidSchema,
          sortBy: SessionSortBySchema.optional(),
          sortOrder: SortOrderSchema.default('desc').optional(),
        }),
      )
      .output(paginated(SessionItemSchema)),

    revoke: oc
      .route({ method: 'POST', path: '/identity/sessions/revoke' })
      .input(z.object({ userId: UuidSchema, id: UuidSchema }))
      .output(IdentitySuccessSchema),

    revokeAll: oc
      .route({ method: 'POST', path: '/identity/sessions/revoke-all' })
      .input(z.object({ userId: UuidSchema }))
      .output(IdentitySuccessSchema),

    listMine: oc
      .route({ method: 'GET', path: '/identity/sessions/me' })
      .input(
        PageQuerySchema.extend({
          sortBy: SessionSortBySchema.optional(),
          sortOrder: SortOrderSchema.default('desc').optional(),
        }),
      )
      .output(paginated(SessionItemSchema)),

    revokeMine: oc
      .route({ method: 'POST', path: '/identity/sessions/me/revoke' })
      .input(z.object({ id: UuidSchema }))
      .output(IdentitySuccessSchema),

    listAll: oc
      .route({ method: 'GET', path: '/identity/sessions/all' })
      .input(
        PageQuerySchema.extend({
          role: z.string().optional(),
          query: z.string().optional(),
          sortBy: SessionSortBySchema.optional(),
          sortOrder: SortOrderSchema.default('desc').optional(),
        }),
      )
      .output(paginated(ActiveSessionItemSchema)),
  },
};
