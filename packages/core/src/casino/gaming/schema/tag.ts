import { pgEnum, pgTable, uuid, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';
import {
  GAME_TAG_TYPES,
  GAME_TAG_VISIBILITIES,
  GameTagMetadataSchema,
} from '@openora/core/contracts';
import { zodJsonb } from '@openora/core/server';
import { game } from './catalog.js';

export const gameTagTypeEnum = pgEnum('game_tag_type', GAME_TAG_TYPES);

export const gameTagVisibilityEnum = pgEnum('game_tag_visibility', GAME_TAG_VISIBILITIES);

export const gameTag = pgTable(
  'game_tag',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    type: gameTagTypeEnum().notNull().default('custom'),
    visibility: gameTagVisibilityEnum().notNull().default('invisible'),
    metadata: zodJsonb(GameTagMetadataSchema.nullable(), 'game_tag.metadata')(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('game_tag_name_key').on(t.name),
    index('game_tag_type_idx').on(t.type),
    index('game_tag_visibility_idx').on(t.visibility),
  ],
);

export const gameTagGame = pgTable(
  'game_tag_game',
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: 'cascade' }),
    tagId: uuid()
      .notNull()
      .references(() => gameTag.id, { onDelete: 'cascade' }),
  },
  (t) => [
    uniqueIndex('game_tag_game_key').on(t.gameId, t.tagId),
    index('game_tag_game_tag_id_idx').on(t.tagId),
  ],
);

export type GameTag = typeof gameTag.$inferSelect;

export type GameTagGame = typeof gameTagGame.$inferSelect;
