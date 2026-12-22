import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  timestamp,
  uniqueIndex,
  index,
  text,
  integer,
  check,
} from 'drizzle-orm/pg-core';
import { CHAT_COOLDOWN_SECONDS_MAX } from '../contract/index.js';
import { chatRoom } from './room.js';
import { chatModerationScope } from './shared.js';

export const chatRoomBan = pgTable(
  'chat_room_ban',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => chatRoom.id, { onDelete: 'cascade' }),
    userId: uuid().notNull(),
    bannedBy: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    liftedAt: timestamp({ withTimezone: true }),
    liftedBy: uuid(),
  },
  (t) => [
    uniqueIndex('chat_room_ban_active_room_user_key')
      .on(t.roomId, t.userId)
      .where(sql`${t.liftedAt} IS NULL`),
    index('chat_room_ban_room_idx').on(t.roomId),
    index('chat_room_ban_user_idx').on(t.userId),
    index('chat_room_ban_expires_at_idx').on(t.expiresAt),
  ],
);

export const chatRoomMute = pgTable(
  'chat_room_mute',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => chatRoom.id, { onDelete: 'cascade' }),
    userId: uuid().notNull(),
    mutedBy: uuid().notNull(),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    liftedAt: timestamp({ withTimezone: true }),
    liftedBy: uuid(),
  },
  (t) => [
    uniqueIndex('chat_room_mute_active_room_user_key')
      .on(t.roomId, t.userId)
      .where(sql`${t.liftedAt} IS NULL`),
    index('chat_room_mute_room_user_idx').on(t.roomId, t.userId),
    index('chat_room_mute_expires_at_idx').on(t.expiresAt),
  ],
);

export const chatRoomRemove = pgTable(
  'chat_room_remove',
  {
    id: uuid().primaryKey().defaultRandom(),
    roomId: uuid()
      .notNull()
      .references(() => chatRoom.id, { onDelete: 'cascade' }),
    userId: uuid().notNull(),
    removedBy: uuid().notNull(),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('chat_room_remove_room_created_at_idx').on(t.roomId, t.createdAt),
    index('chat_room_remove_user_idx').on(t.userId),
  ],
);

export const chatPlatformBan = pgTable(
  'chat_platform_ban',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    bannedBy: uuid().notNull(),
    scope: chatModerationScope().notNull().default('__all_public'),
    roomId: uuid().references(() => chatRoom.id, { onDelete: 'cascade' }),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    liftedAt: timestamp({ withTimezone: true }),
    liftedBy: uuid(),
    expiryRecordedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('chat_platform_ban_active_scope_key')
      .on(t.userId, t.scope)
      .where(sql`${t.liftedAt} IS NULL AND ${t.roomId} IS NULL`),
    uniqueIndex('chat_platform_ban_active_room_key')
      .on(t.userId, t.scope, t.roomId)
      .where(sql`${t.liftedAt} IS NULL AND ${t.roomId} IS NOT NULL`),
    index('chat_platform_ban_user_idx').on(t.userId),
    index('chat_platform_ban_expires_at_idx').on(t.expiresAt),
    index('chat_platform_ban_active_room_idx')
      .on(t.roomId, t.expiresAt)
      .where(sql`${t.liftedAt} IS NULL`),
    index('chat_platform_ban_active_scope_idx')
      .on(t.scope, t.expiresAt)
      .where(sql`${t.liftedAt} IS NULL`),
  ],
);

export const chatMute = pgTable(
  'chat_mute',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    roomId: uuid(),
    scope: chatModerationScope().notNull().default('__global'),
    mutedBy: uuid().notNull(),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    liftedAt: timestamp({ withTimezone: true }),
    liftedBy: uuid(),
    expiryRecordedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('chat_mute_active_scope_key')
      .on(t.userId, t.scope)
      .where(sql`${t.liftedAt} IS NULL AND ${t.roomId} IS NULL`),
    uniqueIndex('chat_mute_active_room_key')
      .on(t.userId, t.scope, t.roomId)
      .where(sql`${t.liftedAt} IS NULL AND ${t.roomId} IS NOT NULL`),
    index('chat_mute_user_room_idx').on(t.userId, t.roomId),
    index('chat_mute_expires_at_idx').on(t.expiresAt),
    index('chat_mute_active_room_idx')
      .on(t.roomId, t.expiresAt)
      .where(sql`${t.liftedAt} IS NULL`),
    index('chat_mute_active_scope_idx')
      .on(t.scope, t.expiresAt)
      .where(sql`${t.liftedAt} IS NULL`),
  ],
);

export const chatPlayerCooldown = pgTable(
  'chat_player_cooldown',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    roomId: uuid(),
    scope: chatModerationScope().notNull(),
    cooldownSeconds: integer().notNull(),
    reason: text().notNull(),
    createdBy: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    liftedAt: timestamp({ withTimezone: true }),
    liftedBy: uuid(),
    expiryRecordedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('chat_player_cooldown_active_scope_key')
      .on(t.userId, t.scope)
      .where(sql`${t.liftedAt} IS NULL AND ${t.roomId} IS NULL`),
    uniqueIndex('chat_player_cooldown_active_room_key')
      .on(t.userId, t.scope, t.roomId)
      .where(sql`${t.liftedAt} IS NULL AND ${t.roomId} IS NOT NULL`),
    index('chat_player_cooldown_user_idx').on(t.userId),
    index('chat_player_cooldown_active_room_idx')
      .on(t.roomId, t.expiresAt)
      .where(sql`${t.liftedAt} IS NULL`),
    index('chat_player_cooldown_active_scope_idx')
      .on(t.scope, t.expiresAt)
      .where(sql`${t.liftedAt} IS NULL`),
    index('chat_player_cooldown_expiry_due_idx')
      .on(t.expiresAt)
      .where(
        sql`${t.expiresAt} IS NOT NULL AND ${t.expiryRecordedAt} IS NULL AND (${t.liftedAt} IS NULL OR ${t.liftedAt} = ${t.expiresAt})`,
      ),
    check(
      'chat_player_cooldown_seconds_check',
      sql`${t.cooldownSeconds} > 0 AND ${t.cooldownSeconds} <= ${sql.raw(String(CHAT_COOLDOWN_SECONDS_MAX))}`,
    ),
    check(
      'chat_player_cooldown_room_scope_check',
      sql`(${t.scope} = 'room') = (${t.roomId} IS NOT NULL)`,
    ),
  ],
);

export type ChatRoomBan = typeof chatRoomBan.$inferSelect;

export type ChatRoomMute = typeof chatRoomMute.$inferSelect;

export type ChatRoomRemove = typeof chatRoomRemove.$inferSelect;

export type ChatPlatformBan = typeof chatPlatformBan.$inferSelect;

export type ChatMute = typeof chatMute.$inferSelect;

export type ChatPlayerCooldown = typeof chatPlayerCooldown.$inferSelect;
