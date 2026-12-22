import { oc } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema, TimestampSchema } from '@openora/core/contracts';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';

export const BlockedUserSchema = z.object({
  blockedId: UuidSchema,
  username: z.string().nullable(),
  createdAt: TimestampSchema,
});

export const BLOCKED_USER_SORT_BY_VALUES = ['createdAt'] as const;

export const BlockedUserSortBySchema = z.enum(BLOCKED_USER_SORT_BY_VALUES).default('createdAt');

export type BlockedUserSortBy = z.infer<typeof BlockedUserSortBySchema>;

export const IgnoredUserSchema = z.object({
  ignoredId: UuidSchema,
  username: z.string().nullable(),
  createdAt: TimestampSchema,
});

export const IGNORED_USER_SORT_BY_VALUES = ['createdAt'] as const;

export const IgnoredUserSortBySchema = z.enum(IGNORED_USER_SORT_BY_VALUES).default('createdAt');

export type IgnoredUserSortBy = z.infer<typeof IgnoredUserSortBySchema>;

export const AdminBlockedUserSchema = z.object({
  blockerId: UuidSchema,
  blockedId: UuidSchema,
  createdAt: TimestampSchema,
});

export const AdminIgnoredUserSchema = z.object({
  ignorerId: UuidSchema,
  ignoredId: UuidSchema,
  createdAt: TimestampSchema,
});

export const relationContract = {
  listBlockedUsers: oc
    .route({ method: 'GET', path: '/chat/blocks' })
    .input(
      z.object({
        ...PageQuerySchema.shape,
        sortBy: BlockedUserSortBySchema,
        sortOrder: SortOrderSchema.default('desc'),
      }),
    )
    .output(paginated(BlockedUserSchema)),

  blockUser: oc
    .route({ method: 'POST', path: '/chat/blocks' })
    .input(z.object({ blockedId: UuidSchema }))
    .output(z.object({ success: z.literal(true) })),

  unblockUser: oc
    .route({ method: 'DELETE', path: '/chat/blocks/{blockedId}' })
    .input(z.object({ blockedId: UuidSchema }))
    .output(z.object({ success: z.literal(true) })),

  listIgnoredUsers: oc
    .route({ method: 'GET', path: '/chat/ignores' })
    .input(
      z.object({
        ...PageQuerySchema.shape,
        sortBy: IgnoredUserSortBySchema,
        sortOrder: SortOrderSchema.default('desc'),
      }),
    )
    .output(paginated(IgnoredUserSchema)),

  ignoreUser: oc
    .route({ method: 'POST', path: '/chat/ignores' })
    .input(z.object({ ignoredId: UuidSchema }))
    .output(z.object({ success: z.literal(true) })),

  unignoreUser: oc
    .route({ method: 'DELETE', path: '/chat/ignores/{ignoredId}' })
    .input(z.object({ ignoredId: UuidSchema }))
    .output(z.object({ success: z.literal(true) })),

  adminListBlockedUsers: oc
    .route({ method: 'GET', path: '/backoffice/chat/blocks' })
    .input(
      z.object({
        ...PageQuerySchema.shape,
        sortBy: BlockedUserSortBySchema,
        sortOrder: SortOrderSchema.default('desc'),
      }),
    )
    .output(paginated(AdminBlockedUserSchema)),

  adminListIgnoredUsers: oc
    .route({ method: 'GET', path: '/backoffice/chat/ignores' })
    .input(
      z.object({
        ...PageQuerySchema.shape,
        sortBy: IgnoredUserSortBySchema,
        sortOrder: SortOrderSchema.default('desc'),
      }),
    )
    .output(paginated(AdminIgnoredUserSchema)),
};
