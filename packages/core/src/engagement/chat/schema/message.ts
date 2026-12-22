import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  jsonb,
  boolean,
  timestamp,
  integer,
  index,
} from 'drizzle-orm/pg-core';
import { type CommandMetadata, ChatAttachmentSchema } from '@openora/core/contracts';
import { zodJsonb } from '@openora/core/server';
import { chatRoom } from './room.js';
import { chatMessageType } from './shared.js';

export const chatMessage = pgTable(
  'chat_message',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid().references(() => chatRoom.id, { onDelete: 'cascade' }),
    userId: uuid().notNull(),
    username: text().notNull(),
    content: text().notNull(),
    type: chatMessageType().notNull().default('user'),
    metadata: jsonb().$type<CommandMetadata>(),
    attachment: zodJsonb(ChatAttachmentSchema, 'chat_message.attachment')(),
    isDeleted: boolean().notNull().default(false),
    deletedAt: timestamp({ withTimezone: true }),
    version: integer().notNull().default(1),
    createdAt: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('chat_msg_room_id_created_at_idx').on(t.roomId, t.createdAt),
    index('chat_msg_created_at_idx').on(t.createdAt),
    index('chat_msg_global_created_at_idx')
      .on(t.createdAt)
      .where(sql`${t.roomId} is null`),
    index('chat_msg_user_id_created_at_idx').on(t.userId, t.createdAt),
  ],
);

export type ChatMessage = typeof chatMessage.$inferSelect;
