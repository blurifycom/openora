import { oc } from '@orpc/contract';
import * as z from 'zod';
import { TimestampSchema, UuidSchema, IdInputSchema } from '@openora/core/contracts';
import {
  ROOM_SLUG_MAX_LENGTH,
  ROOM_RULE_MAX_LENGTH,
  ROOM_NAME_MAX_LENGTH,
  ROOM_ACTIVITY_WINDOW_HOURS_MAX,
  ROOM_ACTIVITY_WINDOW_HOURS_DEFAULT,
} from './constants.js';
import { ChatRoomSchema, RoomIdInput, RoomRefInput, ChatRoomCategorySchema } from './shared.js';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';

export const AdminRoomSortByValues = ['name', 'createdAt'] as const;

export const AdminRoomSortBySchema = z.enum(AdminRoomSortByValues).default('createdAt');

export type AdminRoomSortBy = z.infer<typeof AdminRoomSortBySchema>;

export const ModeratedRoomSortBySchema = z.enum(['name', 'createdAt']).default('name');

export type ModeratedRoomSortBy = z.infer<typeof ModeratedRoomSortBySchema>;

export const ChatRoomSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(ROOM_SLUG_MAX_LENGTH)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const RoomRuleContentSchema = z.string().trim().min(1).max(ROOM_RULE_MAX_LENGTH);

export const AdminChatRoomSchema = ChatRoomSchema.extend({
  memberCount: z.number().int().nonnegative().nullable(),
  recentMessageCount: z.number().int().nonnegative(),
  lastMessageAt: TimestampSchema.nullable(),
});

export type AdminChatRoom = z.infer<typeof AdminChatRoomSchema>;

export const ChatRoomScheduledForDeletionSignalSchema = z.object({
  roomId: UuidSchema,
  scheduledDeletionAt: TimestampSchema.nullable(),
});

export type ChatRoomScheduledForDeletionSignal = z.infer<
  typeof ChatRoomScheduledForDeletionSignalSchema
>;

export const ChatRoomClosedSignalSchema = z.object({ roomId: UuidSchema });

export type ChatRoomClosedSignal = z.infer<typeof ChatRoomClosedSignalSchema>;

export const ChatRoomRuleSchema = z.object({
  id: UuidSchema,
  roomId: UuidSchema,
  createdBy: UuidSchema,
  orderNum: z.number().int(),
  content: z.string(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ChatRoomRule = z.infer<typeof ChatRoomRuleSchema>;

export const ChatRoomConfigurationSchema = z.object({
  id: UuidSchema,
  roomId: UuidSchema,
  slowMode: z.boolean(),
  slowModeSeconds: z.number().int().min(0),
  readOnlyMode: z.boolean(),
  onlyInvitedCanJoin: z.boolean(),
  lockRoom: z.boolean(),
  moderatorInvite: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ChatRoomConfiguration = z.infer<typeof ChatRoomConfigurationSchema>;

const RoomRuleOrderSchema = z.int32().positive();

const RoomRuleIdInputSchema = z.object({ roomId: UuidSchema, id: UuidSchema });

export type RoomRuleIdInput = z.infer<typeof RoomRuleIdInputSchema>;

const CreateRoomRuleInputSchema = z.object({
  roomId: UuidSchema,
  orderNum: RoomRuleOrderSchema.optional(),
  content: RoomRuleContentSchema,
});

export type CreateRoomRuleInput = z.infer<typeof CreateRoomRuleInputSchema>;

const UpdateRoomRuleInputSchema = RoomRuleIdInputSchema.extend({
  orderNum: RoomRuleOrderSchema.optional(),
  content: RoomRuleContentSchema.optional(),
}).refine(({ orderNum, content }) => orderNum !== undefined || content !== undefined, {
  message: 'At least one rule field is required',
});

export type UpdateRoomRuleInput = z.infer<typeof UpdateRoomRuleInputSchema>;

const RoomPostingConfigurationInputSchema = z.object({
  roomId: UuidSchema,
  slowMode: z.boolean().optional(),
  slowModeSeconds: z.int32().min(0).optional(),
  readOnlyMode: z.boolean().optional(),
});

export type RoomPostingConfigurationInput = z.infer<typeof RoomPostingConfigurationInputSchema>;

export const roomContract = {
  listRooms: oc.route({ method: 'GET', path: '/chat/rooms' }).output(z.array(ChatRoomSchema)),

  listModeratedRooms: oc
    .route({ method: 'GET', path: '/chat/rooms/moderated' })
    .input(
      z.object({
        ...PageQuerySchema.shape,
        name: z.string().trim().max(ROOM_NAME_MAX_LENGTH).optional(),
        sortBy: ModeratedRoomSortBySchema,
        sortOrder: SortOrderSchema.default('asc'),
      }),
    )
    .output(paginated(ChatRoomSchema)),

  createPrivateRoom: oc
    .route({ method: 'POST', path: '/chat/rooms/private' })
    .input(z.object({ name: z.string().trim().min(1).max(ROOM_NAME_MAX_LENGTH) }))
    .output(ChatRoomSchema),

  deletePrivateRoom: oc
    .route({ method: 'DELETE', path: '/chat/rooms/{roomId}' })
    .input(RoomIdInput)
    .output(z.object({ success: z.literal(true) })),

  getRoom: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}' })
    .input(RoomIdInput)
    .output(ChatRoomSchema),

  getRoomRules: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}/rules' })
    .input(RoomRefInput)
    .output(z.array(ChatRoomRuleSchema)),

  createRoomRule: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/rules' })
    .input(CreateRoomRuleInputSchema)
    .output(ChatRoomRuleSchema),

  updateRoomRule: oc
    .route({ method: 'PATCH', path: '/chat/rooms/{roomId}/rules/{id}' })
    .input(UpdateRoomRuleInputSchema)
    .output(ChatRoomRuleSchema),

  updatePrivateRoom: oc
    .route({ method: 'PATCH', path: '/chat/rooms/{id}' })
    .input(
      z.object({
        id: UuidSchema,
        name: z.string().trim().min(1).max(ROOM_NAME_MAX_LENGTH),
      }),
    )
    .output(ChatRoomSchema),

  deleteRoomRule: oc
    .route({ method: 'DELETE', path: '/chat/rooms/{roomId}/rules/{id}' })
    .input(RoomRuleIdInputSchema)
    .output(z.object({ success: z.literal(true) })),

  getRoomConfiguration: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}/configuration' })
    .input(RoomIdInput)
    .output(ChatRoomConfigurationSchema),

  updateRoomConfiguration: oc
    .route({ method: 'PATCH', path: '/chat/rooms/{roomId}/configuration' })
    .input(
      RoomPostingConfigurationInputSchema.extend({
        onlyInvitedCanJoin: z.boolean().optional(),
        lockRoom: z.boolean().optional(),
        moderatorInvite: z.boolean().optional(),
      }),
    )
    .output(ChatRoomConfigurationSchema),

  createRoom: oc
    .route({ method: 'POST', path: '/backoffice/chat/rooms' })
    .input(
      z.object({
        name: z.string().trim().min(1).max(ROOM_NAME_MAX_LENGTH),
        slug: ChatRoomSlugSchema,
        category: ChatRoomCategorySchema,
      }),
    )
    .output(ChatRoomSchema),

  updateRoom: oc
    .route({ method: 'PATCH', path: '/backoffice/chat/rooms/{id}' })
    .input(
      z
        .object({
          id: UuidSchema,
          name: z.string().trim().min(1).max(ROOM_NAME_MAX_LENGTH).optional(),
          slug: ChatRoomSlugSchema.optional(),
          category: ChatRoomCategorySchema.optional(),
        })
        .refine(
          ({ name, slug, category }) =>
            name !== undefined || slug !== undefined || category !== undefined,
          {
            message: 'At least one room field is required',
          },
        ),
    )
    .output(ChatRoomSchema),

  adminCreateRoomRule: oc
    .route({ method: 'POST', path: '/backoffice/chat/rooms/{roomId}/rules' })
    .input(CreateRoomRuleInputSchema)
    .output(ChatRoomRuleSchema),

  adminUpdateRoomRule: oc
    .route({ method: 'PATCH', path: '/backoffice/chat/rooms/{roomId}/rules/{id}' })
    .input(UpdateRoomRuleInputSchema)
    .output(ChatRoomRuleSchema),

  adminDeleteRoomRule: oc
    .route({ method: 'DELETE', path: '/backoffice/chat/rooms/{roomId}/rules/{id}' })
    .input(RoomRuleIdInputSchema)
    .output(z.object({ success: z.literal(true) })),

  adminUpdateRoomConfiguration: oc
    .route({ method: 'PATCH', path: '/backoffice/chat/rooms/{roomId}/configuration' })
    .input(
      RoomPostingConfigurationInputSchema.refine(
        ({ slowMode, slowModeSeconds, readOnlyMode }) =>
          slowMode !== undefined || slowModeSeconds !== undefined || readOnlyMode !== undefined,
        { message: 'At least one configuration field is required' },
      ),
    )
    .output(ChatRoomConfigurationSchema),

  listAdminRooms: oc
    .route({ method: 'GET', path: '/backoffice/chat/rooms' })
    .input(
      z.object({
        ...PageQuerySchema.shape,
        name: z.string().trim().max(ROOM_NAME_MAX_LENGTH).optional(),
        category: ChatRoomCategorySchema.optional(),
        sortBy: AdminRoomSortBySchema,
        sortOrder: SortOrderSchema.default('desc'),
        activityWindowHours: z.coerce
          .number()
          .int()
          .min(1)
          .max(ROOM_ACTIVITY_WINDOW_HOURS_MAX)
          .default(ROOM_ACTIVITY_WINDOW_HOURS_DEFAULT),
      }),
    )
    .output(paginated(AdminChatRoomSchema)),

  deleteRoom: oc
    .route({ method: 'DELETE', path: '/backoffice/chat/rooms/{id}' })
    .input(IdInputSchema)
    .output(z.object({ success: z.literal(true) })),
};
