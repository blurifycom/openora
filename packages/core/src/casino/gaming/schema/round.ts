import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  decimal,
  text,
  timestamp,
  index,
  uniqueIndex,
  integer,
} from 'drizzle-orm/pg-core';
import { MONEY_PRECISION, MONEY_SCALE } from '@openora/core/contracts';
import { GAME_ROUND_STATUSES } from '../contract/index.js';
import { gameWagerProductEnum, rtpColumn, gameTypeEnum } from './shared.js';

export const gameRoundStatusEnum = pgEnum('game_round_status', GAME_ROUND_STATUSES);

export const gameRound = pgTable(
  'game_round',
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid().notNull(),
    userId: uuid().notNull(),
    status: gameRoundStatusEnum().notNull().default('active'),
    betAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull().default('0'),
    winAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull().default('0'),
    reversedAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    currency: text().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
    externalRoundId: text(),
    wagerProduct: gameWagerProductEnum(),
    rtp: rtpColumn(),
    stakeTransactionId: uuid(),
    launchHandledAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('game_round_user_id_started_at_idx').on(t.userId, t.startedAt),
    index('game_round_game_id_started_at_idx').on(t.gameId, t.startedAt),
    index('game_round_started_at_idx').on(t.startedAt),
    uniqueIndex('game_round_external_round_id_idx')
      .on(t.externalRoundId)
      .where(sql`${t.externalRoundId} IS NOT NULL`),
    index('game_round_launch_unhandled_idx')
      .on(t.startedAt)
      .where(
        sql`${t.status} = 'active' AND ${t.stakeTransactionId} IS NOT NULL AND ${t.launchHandledAt} IS NULL`,
      ),
  ],
);

export const ledgerGame = pgTable('ledger_game', {
  gameId: uuid().primaryKey(),
  providerId: uuid().notNull(),
  gameType: gameTypeEnum().notNull(),
  wagerProduct: gameWagerProductEnum(),
  rtp: rtpColumn(),
  version: integer().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type GameRoundRow = typeof gameRound.$inferSelect;
