import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { BANNER_LAYOUTS } from '../contract/index.js';

export const bannerLayout = pgEnum('banner_layout', BANNER_LAYOUTS);

export const bannerConfiguration = pgTable(
  'banner_configuration',
  {
    id: uuid().primaryKey().defaultRandom(),
    placement: text().notNull(),
    layout: bannerLayout().notNull(),
    isDefault: boolean().notNull().default(false),
    createdBy: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('banner_configuration_placement_idx').on(t.placement),
    uniqueIndex('banner_configuration_default_per_placement_idx')
      .on(t.placement)
      .where(sql`${t.isDefault} = true`),
  ],
);

export type BannerConfiguration = typeof bannerConfiguration.$inferSelect;
