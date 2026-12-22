import { sql } from 'drizzle-orm';
import { pgTable, uuid, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';

export const chatUserBlock = pgTable(
  'chat_user_block',
  {
    id: uuid().primaryKey().defaultRandom(),
    blockerId: uuid().notNull(),
    blockedId: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('chat_user_block_pair_key')
      .on(t.blockerId, t.blockedId)
      .where(sql`${t.removedAt} IS NULL`),
    index('chat_user_block_blocker_idx').on(t.blockerId),
    index('chat_user_block_blocked_idx')
      .on(t.blockedId)
      .where(sql`${t.removedAt} IS NULL`),
  ],
);

export const chatUserIgnore = pgTable(
  'chat_user_ignore',
  {
    id: uuid().primaryKey().defaultRandom(),
    ignorerId: uuid().notNull(),
    ignoredId: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('chat_user_ignore_pair_key')
      .on(t.ignorerId, t.ignoredId)
      .where(sql`${t.removedAt} IS NULL`),
    index('chat_user_ignore_ignorer_idx').on(t.ignorerId),
  ],
);

export type ChatUserBlock = typeof chatUserBlock.$inferSelect;

export type ChatUserIgnore = typeof chatUserIgnore.$inferSelect;
