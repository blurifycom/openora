import { sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, uniqueIndex, index, pgEnum } from 'drizzle-orm/pg-core';
import { WALLET_DEPOSIT_STATUS_EVENT_STATUSES } from '@openora/core/contracts';

export const walletDepositAddress = pgTable(
  'wallet_deposit_address',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    currency: text().notNull(),
    network: text(),
    address: text().notNull(),
    tag: text(),
    providerName: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_deposit_address_user_id_currency_network_idx')
      .on(t.userId, t.currency, t.network)
      .where(sql`${t.network} IS NOT NULL`),
    uniqueIndex('wallet_deposit_address_user_id_currency_idx')
      .on(t.userId, t.currency)
      .where(sql`${t.network} IS NULL`),
    uniqueIndex('wallet_deposit_address_address_tag_idx')
      .on(t.address, t.tag)
      .where(sql`${t.tag} IS NOT NULL`),
    uniqueIndex('wallet_deposit_address_address_network_currency_idx')
      .on(t.address, t.network, t.currency)
      .where(sql`${t.tag} IS NULL AND ${t.network} IS NOT NULL`),
    index('wallet_deposit_address_address_idx').on(t.address),
  ],
);

export const walletDepositStatusEventStatusEnum = pgEnum(
  'wallet_deposit_status_event_status',
  WALLET_DEPOSIT_STATUS_EVENT_STATUSES,
);

export const walletDepositStatusEvent = pgTable(
  'wallet_deposit_status_event',
  {
    id: uuid().primaryKey().defaultRandom(),
    providerName: text().notNull(),
    externalId: text().notNull(),
    status: walletDepositStatusEventStatusEnum().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_deposit_status_event_provider_external_id_status_idx').on(
      t.providerName,
      t.externalId,
      t.status,
    ),
  ],
);

export type WalletDepositAddress = typeof walletDepositAddress.$inferSelect;

export type WalletDepositStatusEvent = typeof walletDepositStatusEvent.$inferSelect;
