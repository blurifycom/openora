import { pgEnum, pgTable, uuid, boolean, timestamp, integer, text } from 'drizzle-orm/pg-core';
import { PLAYER_STATUSES, LEDGER_PROJECTIONS } from '@openora/core/contracts';

export const ledgerPlayerStatusEnum = pgEnum('ledger_player_status', PLAYER_STATUSES);

export const ledgerPlayEligibility = pgTable('ledger_play_eligibility', {
  userId: uuid().primaryKey(),
  rgBlocked: boolean().notNull(),
  rgBlockedUntil: timestamp({ withTimezone: true }),
  isActive: boolean().notNull(),
  banned: boolean().notNull(),
  banExpires: timestamp({ withTimezone: true }),
  status: ledgerPlayerStatusEnum(),
  version: integer().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const ledgerProjectionHeartbeat = pgTable('ledger_projection_heartbeat', {
  projection: text({ enum: LEDGER_PROJECTIONS }).primaryKey(),
  beatAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
