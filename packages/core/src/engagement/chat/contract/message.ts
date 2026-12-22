import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  UuidSchema,
  TimestampSchema,
  GLOBAL_CHAT_ROOM_ID,
  ChatAttachmentSchema,
  IdInputSchema,
} from '@openora/core/contracts';
import { MAX_MESSAGE_LENGTH } from './constants.js';
import { ChatMessageSchema } from './shared.js';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';

const QueryBooleanSchema = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
);

export const MessageContentSchema = z.string().trim().min(1).max(MAX_MESSAGE_LENGTH);

export const AdminChatMessageDetailSchema = ChatMessageSchema.and(
  z.object({ playerId: UuidSchema.nullable() }),
);

export type AdminChatMessageDetail = z.infer<typeof AdminChatMessageDetailSchema>;

export const AdminChatMessageSchema = z.object({
  id: UuidSchema,
  date: TimestampSchema,
  roomId: UuidSchema.or(z.literal(GLOBAL_CHAT_ROOM_ID)),
  playerId: UuidSchema.nullable(),
  roomName: z.string(),
  content: z.string(),
  attachment: ChatAttachmentSchema.nullable(),
  time: z.string(),
});

export type AdminChatMessage = z.infer<typeof AdminChatMessageSchema>;

function hasContentOrAttachment({
  content,
  attachment,
}: {
  content: string;
  attachment?: z.infer<typeof ChatAttachmentSchema> | null;
}): boolean {
  return content.length > 0 || (attachment !== null && attachment !== undefined);
}

export const SendRoomMessageInputSchema = z
  .object({
    roomId: UuidSchema,
    content: z.string().trim().max(MAX_MESSAGE_LENGTH).default(''),
    attachment: ChatAttachmentSchema.nullish(),
  })
  .refine(hasContentOrAttachment, { message: 'A message needs content or an attachment' });

export const SendGlobalMessageInputSchema = z
  .object({
    content: z.string().trim().max(MAX_MESSAGE_LENGTH).default(''),
    attachment: ChatAttachmentSchema.nullish(),
  })
  .refine(hasContentOrAttachment, { message: 'A message needs content or an attachment' });

export const messageContract = {
  getRoomMessages: oc
    .route({ method: 'GET', path: '/chat/rooms/{roomId}/messages' })
    .input(
      z.object({
        roomId: UuidSchema,
        limit: z.number().int().min(1).max(100).optional(),
        before: z.iso.datetime({ offset: true }).optional(),
      }),
    )
    .output(z.array(ChatMessageSchema)),

  sendRoomMessage: oc
    .route({ method: 'POST', path: '/chat/rooms/{roomId}/messages' })
    .input(SendRoomMessageInputSchema)
    .output(ChatMessageSchema),

  deleteMessage: oc
    .route({ method: 'DELETE', path: '/chat/messages/{id}' })
    .input(IdInputSchema)
    .output(z.object({ success: z.literal(true) })),

  getGlobalMessages: oc
    .route({ method: 'GET', path: '/chat/global' })
    .output(z.array(ChatMessageSchema)),

  sendGlobalMessage: oc
    .route({ method: 'POST', path: '/chat/global' })
    .input(SendGlobalMessageInputSchema)
    .output(ChatMessageSchema),

  adminListRoomMessages: oc
    .route({ method: 'GET', path: '/backoffice/chat/rooms/{roomId}/messages' })
    .input(
      z.object({
        roomId: UuidSchema.or(z.literal(GLOBAL_CHAT_ROOM_ID)),
        ...PageQuerySchema.shape,
        senderId: UuidSchema.optional(),
        playerId: UuidSchema.optional(),
        includeDeleted: QueryBooleanSchema.default(false),
      }),
    )
    .output(paginated(AdminChatMessageDetailSchema)),

  adminListMessages: oc
    .route({ method: 'GET', path: '/backoffice/chat/messages' })
    .input(
      z.object({
        ...PageQuerySchema.shape,
        roomId: UuidSchema.or(z.literal(GLOBAL_CHAT_ROOM_ID)).optional(),
        senderId: UuidSchema.optional(),
        playerId: UuidSchema.optional(),
        search: z.string().trim().max(MAX_MESSAGE_LENGTH).optional(),
        includeDeleted: QueryBooleanSchema.default(false),
        sortOrder: SortOrderSchema.default('desc'),
      }),
    )
    .output(paginated(AdminChatMessageSchema)),

  adminDeleteMessage: oc
    .route({ method: 'DELETE', path: '/backoffice/chat/messages/{id}' })
    .input(IdInputSchema)
    .output(z.object({ success: z.literal(true) })),
};
