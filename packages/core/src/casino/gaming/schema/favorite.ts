import { pgTable, uuid, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { game } from './catalog.js';

export const gameFavorite = pgTable(
  'game_favorite',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('game_favorite_user_id_game_id_key').on(t.userId, t.gameId),
    index('game_favorite_user_id_created_at_idx').on(t.userId, t.createdAt),
  ],
);

export type GameFavorite = typeof gameFavorite.$inferSelect;
