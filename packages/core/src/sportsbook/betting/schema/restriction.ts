import { pgTable, uuid, text, timestamp } from 'drizzle-orm/pg-core';

export const sportsbookPlayerRestriction = pgTable('sportsbook_player_restriction', {
  userId: uuid().primaryKey(),
  reason: text().notNull(),
  restrictedBy: uuid().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
