import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  UuidSchema,
  TimestampSchema,
  ChatModerationScopeSchema,
  CHAT_MODERATION_SCOPES,
  ChatModerationEntrySchema,
  CHAT_MODERATION_LOOKUP_MAX_USERS,
  ChatCooldownEntrySchema,
} from '@openora/core/contracts';
import { PageQuerySchema, queryArraySchema, paginated } from '@openora/core/contracts/kit';
import {
  CHAT_MODERATION_REASON_MAX_LENGTH,
  CHAT_ROOM_RESTRICTION_TYPES,
  CHAT_ROOM_RESTRICTION_SOURCES,
  CHAT_MODERATION_DURATION_SECONDS_MAX,
  CHAT_COOLDOWN_SECONDS_MAX,
} from './constants.js';
import { RoomRefInput, RoomUserInput } from './shared.js';

export const ChatRoomBanSchema = z.object({
  id: UuidSchema,
  roomId: UuidSchema,
  userId: UuidSchema,
  bannedBy: UuidSchema,
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema.nullable(),
  liftedAt: TimestampSchema.nullable(),
});

export const ChatModerationResultSchema = z.object({ success: z.literal(true) });

export type ChatModerationScope = z.infer<typeof ChatModerationScopeSchema>;

export const ChatModerationRoomIdSchema = z.union([UuidSchema, z.enum(CHAT_MODERATION_SCOPES)]);

export type ChatModerationRoomId = z.infer<typeof ChatModerationRoomIdSchema>;

export const ChatPlatformBanSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  reason: z.string(),
  createdAt: TimestampSchema,
  liftedAt: TimestampSchema.nullable(),
  bannedUntil: TimestampSchema.nullable(),
  roomId: UuidSchema.nullable(),
  scope: ChatModerationScopeSchema,
});

const ModerationReasonSchema = z.string().trim().min(1).max(CHAT_MODERATION_REASON_MAX_LENGTH);

export const ChatRoomRestrictionTypeSchema = z.enum(CHAT_ROOM_RESTRICTION_TYPES);

export type ChatRoomRestrictionType = z.infer<typeof ChatRoomRestrictionTypeSchema>;

export const ChatRoomRestrictionSourceSchema = z.enum(CHAT_ROOM_RESTRICTION_SOURCES);

export type ChatRoomRestrictionSource = z.infer<typeof ChatRoomRestrictionSourceSchema>;

export const ChatRoomRestrictionSchema = ChatModerationEntrySchema.extend({
  type: ChatRoomRestrictionTypeSchema,
  source: ChatRoomRestrictionSourceSchema,
  username: z.string().nullable(),
  reason: z.string().nullable(),
  setByName: z.string().nullable(),
  cooldownSeconds: z.number().int().positive().nullable(),
});

export type ChatRoomRestriction = z.infer<typeof ChatRoomRestrictionSchema>;

const AdminModerationInput = z.object({
  userId: UuidSchema,
  reason: ModerationReasonSchema,
  roomId: ChatModerationRoomIdSchema,
  durationSeconds: z
    .number()
    .int()
    .positive()
    .max(CHAT_MODERATION_DURATION_SECONDS_MAX)
    .nullable()
    .default(null),
});

const AdminMuteInput = AdminModerationInput.extend({});

export const AdminChatCooldownInputSchema = AdminModerationInput.extend({
  cooldownSeconds: z.number().int().min(1).max(CHAT_COOLDOWN_SECONDS_MAX),
});

export const AdminLiftChatCooldownInputSchema = z.object({
  userId: UuidSchema,
  roomId: ChatModerationRoomIdSchema,
  reason: ModerationReasonSchema.optional(),
});

const ListRoomRestrictionsInputSchema = RoomRefInput.extend({
  type: ChatRoomRestrictionTypeSchema.optional(),
  ...PageQuerySchema.shape,
});

export type ListRoomRestrictionsInput = z.infer<typeof ListRoomRestrictionsInputSchema>;

const RoomModerationInput = RoomUserInput.extend({
  reason: ModerationReasonSchema.default(''),
  durationSeconds: z
    .number()
    .int()
    .positive()
    .max(CHAT_MODERATION_DURATION_SECONDS_MAX)
    .nullable()
    .default(null),
});

const ModerationListInputSchema = z.strictObject({
  userIds: queryArraySchema(UuidSchema, CHAT_MODERATION_LOOKUP_MAX_USERS).optional(),
});

export const moderationContract = {
  listRoomBlockedUsers: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}/blocked-users' })
    .input(z.object({ roomId: UuidSchema }))
    .output(z.array(ChatRoomBanSchema)),

  banRoomMember: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/ban' })
    .input(RoomModerationInput)
    .output(z.object({ success: z.literal(true) })),

  unbanRoomMember: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/ban/lift' })
    .input(RoomUserInput)
    .output(z.object({ success: z.literal(true) })),

  muteRoomMember: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/mute' })
    .input(RoomModerationInput)
    .output(z.object({ success: z.literal(true) })),

  unmuteRoomMember: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/mute/lift' })
    .input(RoomUserInput)
    .output(z.object({ success: z.literal(true) })),

  adminListRoomRestrictions: oc
    .route({ method: 'GET', path: '/backoffice/chat/rooms/{roomId}/restrictions' })
    .input(ListRoomRestrictionsInputSchema)
    .output(paginated(ChatRoomRestrictionSchema)),

  adminMute: oc
    .route({ method: 'POST', path: '/backoffice/chat/mutes' })
    .input(AdminMuteInput)
    .output(ChatModerationResultSchema),

  adminUnmute: oc
    .route({ method: 'POST', path: '/backoffice/chat/mutes/lift' })
    .input(z.object({ userId: UuidSchema, roomId: ChatModerationRoomIdSchema }))
    .output(ChatModerationResultSchema),

  adminListMutes: oc
    .route({ method: 'GET', path: '/backoffice/chat/mutes' })
    .input(ModerationListInputSchema)
    .output(z.array(ChatModerationEntrySchema)),

  adminSetCooldown: oc
    .route({ method: 'POST', path: '/backoffice/chat/cooldowns' })
    .input(AdminChatCooldownInputSchema)
    .output(ChatModerationResultSchema),

  adminLiftCooldown: oc
    .route({ method: 'POST', path: '/backoffice/chat/cooldowns/lift' })
    .input(AdminLiftChatCooldownInputSchema)
    .output(ChatModerationResultSchema),

  adminListCooldowns: oc
    .route({ method: 'GET', path: '/backoffice/chat/cooldowns' })
    .input(ModerationListInputSchema)
    .output(z.array(ChatCooldownEntrySchema)),

  adminBan: oc
    .route({ method: 'POST', path: '/backoffice/chat/bans' })
    .input(AdminModerationInput)
    .output(ChatModerationResultSchema),

  adminUnban: oc
    .route({ method: 'POST', path: '/backoffice/chat/bans/lift' })
    .input(z.object({ userId: UuidSchema, roomId: ChatModerationRoomIdSchema }))
    .output(ChatModerationResultSchema),

  adminListBans: oc
    .route({ method: 'GET', path: '/backoffice/chat/bans' })
    .input(ModerationListInputSchema)
    .output(z.array(ChatPlatformBanSchema)),
};
