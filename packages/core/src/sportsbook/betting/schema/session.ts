import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, index } from 'drizzle-orm/pg-core';

export const sportsbookSession = pgTable(
  'sportsbook_session',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    provider: text().notNull(),
    currency: text().notNull(),
    countryCode: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    revokedAt: timestamp({ withTimezone: true }),
    providerRevokedAt: timestamp({ withTimezone: true }),
    providerOpenedAt: timestamp({ withTimezone: true }),
    providerRevokeAttemptedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('sportsbook_session_user_id_live_idx')
      .on(t.userId, t.expiresAt)
      .where(sql`${t.revokedAt} IS NULL`),
    index('sportsbook_session_expires_at_live_idx')
      .on(t.expiresAt)
      .where(sql`${t.revokedAt} IS NULL`),
    index('sportsbook_session_unacknowledged_expires_at_id_idx')
      .on(t.expiresAt, t.id)
      .where(sql`${t.revokedAt} IS NOT NULL AND ${t.providerRevokedAt} IS NULL`),
  ],
);

export type SportsbookSessionRow = typeof sportsbookSession.$inferSelect;
