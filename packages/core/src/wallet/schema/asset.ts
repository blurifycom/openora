import { pgTable, uuid, text, decimal, boolean, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { MONEY_PRECISION, MONEY_SCALE } from '@openora/core/contracts';

export const walletAsset = pgTable(
  'wallet_asset',
  {
    id: uuid().primaryKey().defaultRandom(),
    currency: text().notNull(),
    network: text().notNull(),
    providerAssetId: text().notNull(),
    minDeposit: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    minWithdrawal: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    withdrawalFee: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    depositEnabled: boolean().notNull().default(true),
    withdrawalEnabled: boolean().notNull().default(true),
    providerName: text(),
    sweepDustThreshold: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    sweepFeeCeiling: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    poolLiquidityFloor: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [uniqueIndex('wallet_asset_currency_network_idx').on(t.currency, t.network)],
);

export type WalletAssetRow = typeof walletAsset.$inferSelect;
