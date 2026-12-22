import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  uniqueIndex,
  index,
  check,
  integer,
} from 'drizzle-orm/pg-core';
import { chatRoomCategory, chatRoomKind } from './shared.js';

export const chatRoom = pgTable(
  'chat_room',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    slug: text().notNull(),
    category: chatRoomCategory(),
    isPublic: boolean().notNull().default(true),
    joinCode: text(),
    creatorId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp({ withTimezone: true }),
    scheduledDeletionAt: timestamp({ withTimezone: true }),
    kind: chatRoomKind().notNull().default('standard'),
    contextRef: text(),
  },
  (t) => [
    uniqueIndex('chat_room_slug_key').on(t.slug),
    uniqueIndex('chat_room_join_code_key').on(t.joinCode),
    uniqueIndex('chat_room_context_ref_key').on(t.contextRef),
    index('chat_room_deleted_at_idx').on(t.deletedAt),
    index('chat_room_creator_public_deleted_at_idx').on(t.creatorId, t.isPublic, t.deletedAt),
    index('chat_room_scheduled_deletion_idx')
      .on(t.scheduledDeletionAt)
      .where(sql`${t.scheduledDeletionAt} IS NOT NULL`),
    check(
      'chat_room_context_kind_check',
      sql`(${t.kind} = 'context') = (${t.contextRef} IS NOT NULL) AND (${t.kind} = 'standard' OR NOT ${t.isPublic})`,
    ),
  ],
);

export const chatRoomRule = pgTable(
  'chat_room_rule',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => chatRoom.id, { onDelete: 'cascade' }),
    createdBy: uuid().notNull(),
    orderNum: integer().notNull(),
    content: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('chat_room_rule_room_order_idx').on(t.roomId, t.orderNum)],
);

export const chatRoomConfiguration = pgTable(
  'chat_room_configuration',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => chatRoom.id, { onDelete: 'cascade' }),
    slowMode: boolean().notNull().default(false),
    slowModeSeconds: integer().notNull().default(0),
    readOnlyMode: boolean().notNull().default(false),
    onlyInvitedCanJoin: boolean().notNull().default(false),
    lockRoom: boolean().notNull().default(false),
    moderatorInvite: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('chat_room_configuration_room_key').on(t.roomId)],
);

export type ChatRoom = typeof chatRoom.$inferSelect;

export type ChatRoomRule = typeof chatRoomRule.$inferSelect;

export type ChatRoomConfiguration = typeof chatRoomConfiguration.$inferSelect;
