import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  pgEnum,
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  jsonb,
  integer,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { GAME_REVIEW_STATUSES } from '@openora/core/contracts';
import { gameProvider } from './provider.js';
import { gameTypeEnum, gameWagerProductEnum, rtpColumn } from './shared.js';

const rtpRangeCheck = (name: string, rtp: AnyPgColumn) =>
  check(name, sql`${rtp} IS NULL OR (${rtp} >= 0 AND ${rtp} <= 1)`);

export const gameReviewStatusEnum = pgEnum('game_review_status', GAME_REVIEW_STATUSES);

export const game = pgTable(
  'game',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    slug: text().notNull(),
    providerId: uuid()
      .notNull()
      .references(() => gameProvider.id),
    aggregator: text().notNull(),
    gameType: gameTypeEnum().notNull().default('casino'),
    thumbnailUrl: text(),
    customThumbnailUrl: text(),
    isActive: boolean().notNull().default(false),
    isUnavailable: boolean().notNull().default(false),
    reviewStatus: gameReviewStatusEnum().notNull().default('pending'),
    reviewedAt: timestamp({ withTimezone: true }),
    metadata: jsonb(),
    wagerProduct: gameWagerProductEnum(),
    rtp: rtpColumn(),
    ledgerVersion: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    provider: text(),
    category: text(),
  },
  (t) => [
    uniqueIndex('game_slug_key').on(t.slug),
    index('game_provider_id_idx').on(t.providerId),
    index('game_aggregator_idx').on(t.aggregator),
    index('game_name_idx').on(t.name),
    index('game_review_status_idx').on(t.reviewStatus),
    index('game_provider_id_pending_idx')
      .on(t.providerId)
      .where(sql`${t.reviewStatus} = 'pending'`),
    check(
      'game_review_status_active_check',
      sql`NOT ${t.isActive} OR ${t.reviewStatus} IN ('approved', 'auto_approved')`,
    ),
    rtpRangeCheck('game_rtp_range_check', t.rtp),
  ],
);

export type Game = typeof game.$inferSelect;
