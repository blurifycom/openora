import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  timestamp,
  uniqueIndex,
  pgEnum,
  decimal,
  index,
} from 'drizzle-orm/pg-core';
import {
  WALLET_CUSTODY_SWEEP_STATUSES,
  MONEY_PRECISION,
  MONEY_SCALE,
  type WalletCustodySweepStatus,
} from '@openora/core/contracts';

export const walletProviderVault = pgTable(
  'wallet_provider_vault',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    providerName: text().notNull(),
    vaultAccountId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_provider_vault_user_id_provider_name_idx').on(t.userId, t.providerName),
    uniqueIndex('wallet_provider_vault_provider_name_vault_account_id_idx').on(
      t.providerName,
      t.vaultAccountId,
    ),
  ],
);

export const walletCustodySweepStatusEnum = pgEnum(
  'wallet_custody_sweep_status',
  WALLET_CUSTODY_SWEEP_STATUSES,
);

export const walletCustodySweep = pgTable(
  'wallet_custody_sweep',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    providerName: text().notNull(),
    currency: text().notNull(),
    network: text().notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    estimatedFee: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    externalId: text(),
    poolRef: text(),
    txHash: text(),
    status: walletCustodySweepStatusEnum()
      .$type<WalletCustodySweepStatus>()
      .notNull()
      .default('pending'),
    runId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('wallet_custody_sweep_user_id_currency_network_idx')
      .on(t.userId, t.currency, t.network)
      .where(sql`status IN ('pending','processing','unknown')`),
    uniqueIndex('wallet_custody_sweep_external_id_idx')
      .on(t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index('wallet_custody_sweep_status_created_at_idx').on(t.status, t.createdAt),
    index('wallet_custody_sweep_provider_name_created_at_idx').on(t.providerName, t.createdAt),
  ],
);

export type WalletCustodySweep = typeof walletCustodySweep.$inferSelect;
