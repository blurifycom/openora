import { pgTable, uuid, text, jsonb, timestamp } from 'drizzle-orm/pg-core';

export const page = pgTable('page', {
  id: uuid().primaryKey().defaultRandom(),
  slug: text().notNull().unique(),
  title: text().notNull(),
  content: jsonb().notNull().default({}),
  publishedAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .$onUpdateFn(() => new Date()),
});

export type Page = typeof page.$inferSelect;
