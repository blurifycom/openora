import { sql } from 'drizzle-orm';
import { pgTable, uuid, timestamp, uniqueIndex, index, check } from 'drizzle-orm/pg-core';
import { bannerConfiguration } from './configuration.js';

export const bannerSchedule = pgTable(
  'banner_schedule',
  {
    id: uuid().primaryKey().defaultRandom(),
    bannerConfigurationId: uuid()
      .notNull()
      .references(() => bannerConfiguration.id, { onDelete: 'cascade' }),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    createdBy: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('banner_schedule_configuration_id_idx').on(t.bannerConfigurationId),
    index('banner_schedule_starts_ends_idx').on(t.startsAt, t.endsAt),
    index('banner_schedule_ends_at_idx').on(t.endsAt),
    check('banner_schedule_ends_after_starts_check', sql`${t.endsAt} > ${t.startsAt}`),
  ],
);

export type BannerSchedule = typeof bannerSchedule.$inferSelect;
