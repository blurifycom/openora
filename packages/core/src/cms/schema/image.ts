import { pgTable, uuid, integer, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { DEFAULT_LOCALE } from '../contract/index.js';
import { bannerConfiguration } from './configuration.js';

export const bannerImage = pgTable(
  'banner_image',
  {
    id: uuid().primaryKey().defaultRandom(),
    bannerConfigurationId: uuid()
      .notNull()
      .references(() => bannerConfiguration.id, { onDelete: 'cascade' }),
    sortOrder: integer().notNull(),
    locale: text().notNull().default(DEFAULT_LOCALE),
    desktopImageUrl: text().notNull(),
    mobileImageUrl: text().notNull(),
    linkUrl: text(),
    desktopImageSizeBytes: integer(),
    mobileImageSizeBytes: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('banner_image_configuration_sort_locale_idx').on(
      t.bannerConfigurationId,
      t.sortOrder,
      t.locale,
    ),
    index('banner_image_desktop_image_url_idx').on(t.desktopImageUrl),
    index('banner_image_mobile_image_url_idx').on(t.mobileImageUrl),
  ],
);

export type BannerImageRow = typeof bannerImage.$inferSelect;
