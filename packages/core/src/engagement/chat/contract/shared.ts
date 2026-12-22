import * as z from 'zod';
import {
  UuidSchema,
  TimestampSchema,
  CommandMetadataSchema,
  ChatAttachmentSchema,
  SystemChatMessageSchema,
  GLOBAL_CHAT_ROOM_ID,
} from '@openora/core/contracts';
import { SortOrderSchema } from '@openora/core/contracts/kit';

export type SortOrder = z.infer<typeof SortOrderSchema>;

export const CHAT_ROOM_CATEGORIES = [
  'games-sports',
  'regions',
  'languages',
  'private-channels',
] as const;

export const ChatRoomCategorySchema = z.enum(CHAT_ROOM_CATEGORIES);

export type ChatRoomCategory = z.infer<typeof ChatRoomCategorySchema>;

export const ChatRoomSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  slug: z.string(),
  category: ChatRoomCategorySchema.nullable(),
  isPublic: z.boolean(),
  joinCode: z.string().nullable(),
  creatorId: UuidSchema.nullable(),
  createdAt: TimestampSchema,
  scheduledDeletionAt: TimestampSchema.nullable(),
  isBanned: z.boolean(),
  bannedUntil: TimestampSchema.nullable(),
});

export type ChatRoom = z.infer<typeof ChatRoomSchema>;

export const ChatAvatarUrlSchema = z.url().nullable();

const UserChatMessageSchema = z.object({
  id: UuidSchema,
  roomId: UuidSchema.nullable(),
  userId: UuidSchema,
  username: z.string(),
  avatarUrl: ChatAvatarUrlSchema,
  content: z.string(),
  type: z.literal('user'),
  metadata: CommandMetadataSchema.nullable(),
  attachment: ChatAttachmentSchema.nullable(),
  isDeleted: z.boolean(),
  createdAt: TimestampSchema,
});

export const ChatMessageSchema = z.discriminatedUnion('type', [
  UserChatMessageSchema,
  SystemChatMessageSchema,
]);

export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const RoomIdInput = z.object({ roomId: UuidSchema });

export const RoomRefInput = z.object({ roomId: UuidSchema.or(z.literal(GLOBAL_CHAT_ROOM_ID)) });

export const RoomUserInput = z.object({ roomId: UuidSchema, userId: UuidSchema });
