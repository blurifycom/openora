import * as z from 'zod';
import { TimestampSchema, UuidSchema } from '../common.js';
import { CommandMetadataSchema } from '../chat-command.js';
import { SystemEventMetadataSchema } from '../chat-command-metadata.js';
import { ChatContextRefSchema, EnsureChatContextRoomInputSchema } from '../chat-context-room.js';
import { authContextBase } from './shared.js';

export const chatEvents = {
  'chat.message.sent': z.object({
    messageId: UuidSchema,
    roomId: UuidSchema.nullable(),
    userId: UuidSchema,
  }),

  'chat.system_message.upserted': z.object({
    messageId: UuidSchema,
    roomId: UuidSchema.nullable(),
    actorId: UuidSchema,
    username: z.string(),
    metadata: CommandMetadataSchema,
    version: z.number().int().positive(),
  }),

  'chat.context_room.command_issued': z.discriminatedUnion('op', [
    EnsureChatContextRoomInputSchema.extend({ op: z.literal('ensure'), roomId: UuidSchema }),
    z.object({ op: z.literal('close'), ref: ChatContextRefSchema }),
    z.object({
      op: z.literal('post_system_event'),
      ref: ChatContextRefSchema,
      messageId: UuidSchema,
      metadata: SystemEventMetadataSchema,
    }),
  ]),

  'chat.user.blocked': authContextBase.extend({
    blockerId: UuidSchema,
    actorPlayerId: UuidSchema.nullable(),
    blockedId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.user.unblocked': authContextBase.extend({
    blockerId: UuidSchema,
    actorPlayerId: UuidSchema.nullable(),
    blockedId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.user.ignored': authContextBase.extend({
    ignorerId: UuidSchema,
    actorPlayerId: UuidSchema.nullable(),
    ignoredId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.user.unignored': authContextBase.extend({
    ignorerId: UuidSchema,
    actorPlayerId: UuidSchema.nullable(),
    ignoredId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),

  'chat.room.created': authContextBase.extend({
    roomId: UuidSchema,
    name: z.string(),
    slug: z.string(),
    category: z.string().nullable(),
    actorId: UuidSchema.optional(),
  }),
  'chat.room.deleted': authContextBase.extend({
    roomId: UuidSchema,
    actorId: UuidSchema.optional(),
    before: z.object({ name: z.string(), slug: z.string(), category: z.string().nullable() }),
  }),
  'chat.room.updated': authContextBase.extend({
    roomId: UuidSchema,
    actorId: UuidSchema.optional(),
    before: z.object({ name: z.string(), slug: z.string(), category: z.string().nullable() }),
    after: z.object({ name: z.string(), slug: z.string(), category: z.string().nullable() }),
  }),

  'chat.private_room.created': authContextBase.extend({
    roomId: UuidSchema,
    creatorId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.private_room.deleted': authContextBase.extend({
    roomId: UuidSchema,
    creatorId: UuidSchema,
    playerId: UuidSchema.nullable(),
    before: z.object({ name: z.string(), slug: z.string(), category: z.string().nullable() }),
    after: z.object({ deletedAt: z.string() }),
  }),
  'chat.room.member.joined': authContextBase.extend({
    roomId: UuidSchema,
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    adminId: UuidSchema.optional(),
    auditRecorded: z.literal(true).optional(),
  }),
  'chat.room.invite.sent': authContextBase.extend({
    inviteId: UuidSchema,
    roomId: UuidSchema,
    inviterId: UuidSchema,
    inviteeId: UuidSchema,
    inviterUsername: z.string(),
    roomName: z.string(),
    playerId: UuidSchema.nullable(),
  }),
  'chat.room.invite.withheld': authContextBase.extend({
    inviteId: UuidSchema,
    roomId: UuidSchema,
    inviterId: UuidSchema,
    inviteeId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.room.invite.accepted': authContextBase.extend({
    inviteId: UuidSchema,
    roomId: UuidSchema,
    inviterId: UuidSchema,
    inviteeId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.room.invite.declined': authContextBase.extend({
    inviteId: UuidSchema,
    roomId: UuidSchema,
    inviterId: UuidSchema,
    inviteeId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.room.invite.expired': authContextBase.extend({
    inviteId: UuidSchema,
    roomId: UuidSchema,
    inviterId: UuidSchema,
    inviteeId: UuidSchema,
    actorId: UuidSchema.optional(),
    actorPlayerId: UuidSchema.nullable().optional(),
  }),
  'chat.room.member.left': authContextBase.extend({
    roomId: UuidSchema,
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.room.member.kicked': authContextBase.extend({
    roomId: UuidSchema,
    userId: UuidSchema,
    kickedBy: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'chat.room.member.removed': authContextBase.extend({
    roomId: UuidSchema,
    userId: UuidSchema,
    removedBy: UuidSchema,
  }),
  'chat.room.member.role-changed': authContextBase.extend({
    roomId: UuidSchema,
    userId: UuidSchema,
    changedBy: UuidSchema,
    role: z.enum(['member', 'moderator']),
    previousRole: z.enum(['member', 'moderator']),
    playerId: UuidSchema.nullable(),
  }),
  'chat.room.member.banned': authContextBase.extend({
    roomId: UuidSchema,
    userId: UuidSchema,
    bannedBy: UuidSchema,
    playerId: UuidSchema.nullable(),
    reason: z.string().optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
    replaced: z
      .object({ banId: UuidSchema, expiresAt: z.iso.datetime().nullable() })
      .nullable()
      .optional(),
  }),

  'chat.room.ownership.transferred': authContextBase.extend({
    roomId: UuidSchema,
    roomName: z.string(),
    previousOwnerId: UuidSchema,
    newOwnerId: UuidSchema,
    reason: z.literal('account-closed'),
  }),
  'chat.room.scheduled_for_deletion': authContextBase.extend({
    roomId: UuidSchema,
    roomName: z.string(),
    previousOwnerId: UuidSchema,
    memberIds: z.array(UuidSchema),
    scheduledDeletionAt: TimestampSchema,
  }),
  'chat.room.deletion.cancelled': authContextBase.extend({
    roomId: UuidSchema,
    roomName: z.string(),
    ownerId: UuidSchema,
    memberIds: z.array(UuidSchema),
  }),
  'chat.private_room.purged': authContextBase.extend({
    roomId: UuidSchema,
    messageCount: z.number().int(),
  }),
} as const;

export const chatMentionEvents = {
  'chat.user.mentioned': z.object({
    mentionedUserId: UuidSchema,
    byUserId: UuidSchema,
    byUsername: z.string().min(1).optional(),
    roomId: UuidSchema.nullable(),
    messageId: z.string(),
  }),
} as const;
