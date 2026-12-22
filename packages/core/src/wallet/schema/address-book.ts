import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';

export const walletWithdrawalAddress = pgTable(
  'wallet_withdrawal_address',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    label: text().notNull(),
    currency: text().notNull(),
    network: text().notNull(),
    address: text().notNull(),
    destinationTag: text(),
    providerName: text(),
    providerWalletId: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_withdrawal_address_user_id_currency_network_address_idx').on(
      t.userId,
      t.currency,
      t.network,
      t.address,
      sql`coalesce(${t.destinationTag}, '')`,
    ),
    index('wallet_withdrawal_address_user_id_created_at_idx').on(t.userId, t.createdAt),
  ],
);

export type WalletWithdrawalAddressRow = typeof walletWithdrawalAddress.$inferSelect;
