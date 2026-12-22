import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { SPORTSBOOK_FINDING_KINDS, SPORTSBOOK_FINDING_STATUSES } from '../contract/index.js';
import { sportsbookBet } from './bet.js';

export const sportsbookFindingKindEnum = pgEnum(
  'sportsbook_finding_kind',
  SPORTSBOOK_FINDING_KINDS,
);

export const sportsbookFindingStatusEnum = pgEnum(
  'sportsbook_finding_status',
  SPORTSBOOK_FINDING_STATUSES,
);

export const sportsbookReconciliationFinding = pgTable(
  'sportsbook_reconciliation_finding',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: sportsbookFindingKindEnum().notNull(),
    provider: text(),
    betId: uuid().references(() => sportsbookBet.id),
    userId: uuid(),
    dedupeKey: text().notNull(),
    detail: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    status: sportsbookFindingStatusEnum().notNull().default('open'),
    resolvedBy: uuid(),
    resolvedAt: timestamp({ withTimezone: true }),
    resolutionNote: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sportsbook_reconciliation_finding_open_dedupe_key_idx')
      .on(t.dedupeKey)
      .where(sql`${t.status} = 'open'`),
    index('sportsbook_reconciliation_finding_status_created_at_idx').on(t.status, t.createdAt),
    index('sportsbook_reconciliation_finding_created_at_idx').on(t.createdAt, t.id),
    index('sportsbook_reconciliation_finding_bet_id_kind_idx').on(t.betId, t.kind),
    index('sportsbook_reconciliation_finding_user_id_created_at_idx').on(
      t.userId,
      t.createdAt,
      t.id,
    ),
  ],
);

export type SportsbookFindingRow = typeof sportsbookReconciliationFinding.$inferSelect;
