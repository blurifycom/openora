import { pgTable, uuid, text, boolean, jsonb, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const gameProvider = pgTable(
  'game_provider',
  {
    id: uuid().primaryKey().defaultRandom(),
    slug: text().notNull(),
    name: text().notNull(),
    logoUrl: text(),
    customLogoUrl: text(),
    isActive: boolean().notNull().default(false),
    autoApproveNewGames: boolean().notNull().default(false),
    metadata: jsonb(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('game_provider_slug_key').on(t.slug)],
);

export const gameProviderAggregatorMapping = pgTable(
  'game_provider_aggregator_mapping',
  {
    id: uuid().primaryKey().defaultRandom(),
    providerId: uuid()
      .notNull()
      .references(() => gameProvider.id, { onDelete: 'cascade' }),
    aggregator: text().notNull(),
    vendorId: text().notNull(),
  },
  (t) => [
    uniqueIndex('game_provider_aggregator_mapping_provider_aggregator_key').on(
      t.providerId,
      t.aggregator,
    ),
    uniqueIndex('game_provider_aggregator_mapping_aggregator_vendor_id_key').on(
      t.aggregator,
      t.vendorId,
    ),
  ],
);

export type GameProvider = typeof gameProvider.$inferSelect;

export type GameProviderAggregatorMapping = typeof gameProviderAggregatorMapping.$inferSelect;
