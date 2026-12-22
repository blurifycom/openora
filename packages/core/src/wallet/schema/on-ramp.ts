import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  timestamp,
  decimal,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import {
  ON_RAMP_STATUSES,
  MONEY_PRECISION,
  MONEY_SCALE,
  type OnRampStatus,
} from '@openora/core/contracts';

export const walletOnRampOrderStatusEnum = pgEnum('wallet_on_ramp_order_status', ON_RAMP_STATUSES);

export const walletOnRampOrder = pgTable(
  'wallet_on_ramp_order',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    externalId: text(),
    idempotencyKey: uuid().notNull(),
    checkoutUrl: text(),
    expiresAt: timestamp({ withTimezone: true }),
    fiatAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    fiatCurrency: text().notNull(),
    currency: text().notNull(),
    network: text().notNull(),
    walletAddress: text().notNull(),
    walletTag: text(),
    status: walletOnRampOrderStatusEnum().$type<OnRampStatus>().notNull().default('pending'),
    cryptoAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    txHash: text(),
    gatewayId: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('wallet_on_ramp_order_external_id_idx')
      .on(t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    uniqueIndex('wallet_on_ramp_order_user_id_idempotency_key_idx').on(t.userId, t.idempotencyKey),
    index('wallet_on_ramp_order_user_id_status_idx').on(t.userId, t.status),
  ],
);

export type WalletOnRampOrder = typeof walletOnRampOrder.$inferSelect;
