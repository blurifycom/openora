import { pgTable, uuid, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const walletWithdrawalHold = pgTable(
  'wallet_withdrawal_hold',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    source: text().notNull(),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [uniqueIndex('wallet_withdrawal_hold_user_id_source_idx').on(t.userId, t.source)],
);
