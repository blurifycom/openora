import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
  decimal,
} from 'drizzle-orm/pg-core';
import {
  WALLET_JOB_RUN_STATUSES,
  type WalletJobRunStatus,
  WALLET_RECONCILIATION_FINDING_KINDS,
  WALLET_RECONCILIATION_FINDING_STATUSES,
  type WalletReconciliationFindingKind,
  MONEY_PRECISION,
  MONEY_SCALE,
  type WalletReconciliationFindingStatus,
} from '@openora/core/contracts';

export const walletJobRunStatusEnum = pgEnum('wallet_job_run_status', WALLET_JOB_RUN_STATUSES);

export const walletJobRun = pgTable(
  'wallet_job_run',
  {
    id: uuid().primaryKey().defaultRandom(),
    jobName: text().notNull(),
    runId: uuid().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp({ withTimezone: true }),
    status: walletJobRunStatusEnum().$type<WalletJobRunStatus>().notNull().default('running'),
    summary: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_job_run_job_name_idx')
      .on(t.jobName)
      .where(sql`${t.finishedAt} IS NULL`),
    index('wallet_job_run_job_name_started_at_idx').on(t.jobName, t.startedAt),
  ],
);

export const walletReconciliationFindingKindEnum = pgEnum(
  'wallet_reconciliation_finding_kind',
  WALLET_RECONCILIATION_FINDING_KINDS,
);

export const walletReconciliationFindingStatusEnum = pgEnum(
  'wallet_reconciliation_finding_status',
  WALLET_RECONCILIATION_FINDING_STATUSES,
);

export const walletReconciliationFinding = pgTable(
  'wallet_reconciliation_finding',
  {
    id: uuid().primaryKey().defaultRandom(),
    runId: uuid().notNull(),
    providerName: text().notNull(),
    kind: walletReconciliationFindingKindEnum().$type<WalletReconciliationFindingKind>().notNull(),
    currency: text(),
    network: text(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    address: text(),
    tag: text(),
    txHash: text(),
    sourceAddress: text(),
    externalId: text(),
    transactionId: uuid(),
    detail: text(),
    status: walletReconciliationFindingStatusEnum()
      .$type<WalletReconciliationFindingStatus>()
      .notNull()
      .default('open'),
    resolvedBy: uuid(),
    resolvedAt: timestamp({ withTimezone: true }),
    resolutionNote: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_reconciliation_finding_kind_provider_external_id_idx')
      .on(t.kind, t.providerName, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index('wallet_reconciliation_finding_status_created_at_idx').on(t.status, t.createdAt),
    index('wallet_reconciliation_finding_run_id_idx').on(t.runId),
    index('wallet_reconciliation_finding_open_kind_external_id_idx')
      .on(t.kind, t.providerName, t.externalId)
      .where(sql`${t.status} = 'open'`),
  ],
);

export const walletRefundedDeposit = pgTable(
  'wallet_refunded_deposit',
  {
    id: uuid().primaryKey().defaultRandom(),
    providerName: text().notNull(),
    externalId: text().notNull(),
    findingId: uuid()
      .notNull()
      .references(() => walletReconciliationFinding.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_refunded_deposit_provider_external_id_idx').on(
      t.providerName,
      t.externalId,
    ),
  ],
);

export type WalletJobRun = typeof walletJobRun.$inferSelect;

export type WalletReconciliationFindingRow = typeof walletReconciliationFinding.$inferSelect;

export type WalletRefundedDeposit = typeof walletRefundedDeposit.$inferSelect;
