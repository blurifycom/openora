import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  uniqueIndex,
  check,
  index,
} from 'drizzle-orm/pg-core';
import {
  GAME_SORT_DIRECTIONS,
  GAME_CATEGORY_MEMBERSHIP_MODES,
  GAME_CATEGORY_GAME_SOURCES,
  GameCategoryTranslationsSchema,
  GameSortParamsSchema,
  GameCategoryRuleSchema,
} from '@openora/core/contracts';
import { zodJsonb } from '@openora/core/server';
import { game } from './catalog.js';

export const gameSortDirectionEnum = pgEnum('game_sort_direction', GAME_SORT_DIRECTIONS);

export const gameCategoryMembershipModeEnum = pgEnum(
  'game_category_membership_mode',
  GAME_CATEGORY_MEMBERSHIP_MODES,
);

export const gameCategoryGameSourceEnum = pgEnum(
  'game_category_game_source',
  GAME_CATEGORY_GAME_SOURCES,
);

export const gameCategory = pgTable(
  'game_category',
  {
    id: uuid().primaryKey().defaultRandom(),
    slug: text().notNull(),
    name: text().notNull(),
    translations: zodJsonb(GameCategoryTranslationsSchema, 'game_category.translations')()
      .notNull()
      .default({}),
    icon: text(),
    sortOrder: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    sortKey: text().notNull().default('manual'),
    sortDirection: gameSortDirectionEnum(),
    sortParams: zodJsonb(GameSortParamsSchema, 'game_category.sort_params')().notNull().default({}),
    rankSeq: integer().notNull().default(0),
    rankDirtyAt: timestamp({ withTimezone: true }),
    rankedAt: timestamp({ withTimezone: true }),
    rankFailures: integer().notNull().default(0),
    membershipMode: gameCategoryMembershipModeEnum().notNull().default('manual'),
    membershipRule: zodJsonb(GameCategoryRuleSchema.nullable(), 'game_category.membership_rule')(),
    membershipSeq: integer().notNull().default(0),
    membershipEvaluatedAt: timestamp({ withTimezone: true }),
    membershipAttemptedAt: timestamp({ withTimezone: true }),
    membershipLastError: text(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('game_category_slug_key').on(t.slug),
    check(
      'game_category_membership_rule_check',
      sql`${t.membershipMode} = 'manual' OR ${t.membershipRule} IS NOT NULL`,
    ),
  ],
);

export const gameCategoryGame = pgTable(
  'game_category_game',
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid()
      .notNull()
      .references(() => game.id, { onDelete: 'cascade' }),
    categoryId: uuid()
      .notNull()
      .references(() => gameCategory.id, { onDelete: 'cascade' }),
    position: integer(),
    rank: integer(),
    pinnedPosition: integer(),
    source: gameCategoryGameSourceEnum().notNull().default('manual'),
  },
  (t) => [
    uniqueIndex('game_category_game_key').on(t.gameId, t.categoryId),
    index('game_category_game_category_id_rank_idx').on(t.categoryId, t.rank),
    uniqueIndex('game_category_game_category_id_pinned_position_key')
      .on(t.categoryId, t.pinnedPosition)
      .where(sql`${t.pinnedPosition} IS NOT NULL`),
    check('game_category_game_pinned_position_check', sql`${t.pinnedPosition} >= 0`),
  ],
);

export type GameCategory = typeof gameCategory.$inferSelect;

export type GameCategoryGame = typeof gameCategoryGame.$inferSelect;
