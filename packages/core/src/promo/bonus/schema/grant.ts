import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  jsonb,
  decimal,
  timestamp,
  uniqueIndex,
  index,
  check,
  foreignKey,
} from 'drizzle-orm/pg-core';
import {
  type BonusGrantTerms,
  type WagerContributionMode,
  type BonusGrantConversion,
  BONUS_GRANT_STATUSES,
  BONUS_GRANT_SOURCES,
  BONUS_FORFEIT_REASONS,
  type BonusGrantSource,
  MONEY_PRECISION,
  MONEY_SCALE,
  type BonusGrantStatus,
  type BonusForfeitReason,
  BONUS_GRANT_ENTRY_TYPES,
  type BonusGrantEntryType,
} from '@openora/core/contracts';
import type { StakeWagerInputs } from '../contract/index.js';
import type { WagerWeightRow } from '../service/wagering/weighted-stake.js';

export type GrantTermsSnapshot = BonusGrantTerms & {
  weights: WagerWeightRow[];
  dustThreshold?: string;
  contributionMode?: WagerContributionMode;
  referenceEdge?: string;
  weightProfileVersion?: number;
  convertedFrom?: BonusGrantConversion;
};

export const promoGrantStatusEnum = pgEnum('promo_grant_status', BONUS_GRANT_STATUSES);

export const promoGrantSourceEnum = pgEnum('promo_grant_source', BONUS_GRANT_SOURCES);

export const promoForfeitReasonEnum = pgEnum('promo_forfeit_reason', BONUS_FORFEIT_REASONS);

export const promoGrant = pgTable(
  'promo_grant',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    currency: text().notNull(),
    source: promoGrantSourceEnum().$type<BonusGrantSource>().notNull(),
    sourceRef: text().notNull(),
    offerId: uuid(),
    terms: jsonb().$type<GrantTermsSnapshot>().notNull(),
    grantedAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    bonusBalance: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    wageringRequired: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    wageringProgress: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    unlinkedCash: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    linkedCash: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull().default('0'),
    status: promoGrantStatusEnum().$type<BonusGrantStatus>().notNull().default('active'),
    forfeitReason: promoForfeitReasonEnum().$type<BonusForfeitReason>(),
    forfeitedBy: uuid(),
    forfeitNote: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    activatedAt: timestamp({ withTimezone: true }),
    closedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('promo_grant_user_id_source_source_ref_idx').on(t.userId, t.source, t.sourceRef),
    uniqueIndex('promo_grant_id_user_id_currency_idx').on(t.id, t.userId, t.currency),
    index('promo_grant_user_id_currency_expires_at_idx')
      .on(t.userId, t.currency, t.expiresAt)
      .where(sql`${t.status} in ('pending', 'active')`),
    index('promo_grant_expires_at_idx')
      .on(t.expiresAt)
      .where(sql`${t.status} in ('pending', 'active')`),
    index('promo_grant_user_id_created_at_idx').on(t.userId, t.createdAt, t.id),
    index('promo_grant_activated_at_idx')
      .on(t.activatedAt)
      .where(sql`${t.activatedAt} is not null`),
    index('promo_grant_closed_at_idx')
      .on(t.closedAt)
      .where(sql`${t.closedAt} is not null`),
    index('promo_grant_created_at_idx').on(t.createdAt, t.id),
    check('promo_grant_bonus_balance_non_negative', sql`${t.bonusBalance} >= 0`),
    check(
      'promo_grant_cash_buckets_non_negative',
      sql`${t.unlinkedCash} >= 0 AND ${t.linkedCash} >= 0`,
    ),
    check(
      'promo_grant_progress_within_requirement',
      sql`${t.wageringProgress} >= 0 AND ${t.wageringProgress} <= ${t.wageringRequired}`,
    ),
    check(
      'promo_grant_forfeit_reason_matches_status',
      sql`(${t.status} = 'forfeited') = (${t.forfeitReason} is not null)`,
    ),
  ],
);

export const promoGrantEntryTypeEnum = pgEnum('promo_grant_entry_type', BONUS_GRANT_ENTRY_TYPES);

export const promoGrantEntry = pgTable(
  'promo_grant_entry',
  {
    id: uuid().primaryKey().defaultRandom(),
    grantId: uuid().notNull(),
    userId: uuid().notNull(),
    currency: text().notNull(),
    type: promoGrantEntryTypeEnum().$type<BonusGrantEntryType>().notNull(),
    bonusAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    realAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull().default('0'),
    unlinkedAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    linkedAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    wageringDelta: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    wagerInputs: jsonb().$type<StakeWagerInputs>(),
    balanceAfter: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    externalRoundId: text(),
    providerName: text(),
    walletTransactionId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.grantId, t.userId, t.currency],
      foreignColumns: [promoGrant.id, promoGrant.userId, promoGrant.currency],
    }).onDelete('restrict'),
    index('promo_grant_entry_user_id_currency_provider_name_external_round_id_idx')
      .on(t.userId, t.currency, t.providerName, t.externalRoundId)
      .where(sql`${t.externalRoundId} is not null`),
    index('promo_grant_entry_grant_id_created_at_idx').on(t.grantId, t.createdAt),
    index('promo_grant_entry_user_id_created_at_idx').on(t.userId, t.createdAt),
  ],
);

export type PromoGrant = typeof promoGrant.$inferSelect;

export type PromoGrantEntry = typeof promoGrantEntry.$inferSelect;

export const promoGrantRound = pgTable(
  'promo_grant_round',
  {
    id: uuid().primaryKey().defaultRandom(),
    grantId: uuid().notNull(),
    userId: uuid().notNull(),
    currency: text().notNull(),
    providerName: text().notNull(),
    externalRoundId: text().notNull(),
    progressPending: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    openedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    check('promo_grant_round_progress_pending_non_negative', sql`${t.progressPending} >= 0`),
    foreignKey({
      columns: [t.grantId, t.userId, t.currency],
      foreignColumns: [promoGrant.id, promoGrant.userId, promoGrant.currency],
    }).onDelete('restrict'),
    uniqueIndex('promo_grant_round_grant_id_provider_name_external_round_id_idx').on(
      t.grantId,
      t.providerName,
      t.externalRoundId,
    ),
    index('promo_grant_round_grant_id_open_idx')
      .on(t.grantId)
      .where(sql`${t.settledAt} is null`),
    index('promo_grant_round_round_key_idx').on(
      t.userId,
      t.currency,
      t.providerName,
      t.externalRoundId,
    ),
  ],
);

export type PromoGrantRound = typeof promoGrantRound.$inferSelect;

export const promoGrantDeposit = pgTable('promo_grant_deposit', {
  transactionId: uuid().primaryKey(),
  grantId: uuid()
    .notNull()
    .references(() => promoGrant.id, { onDelete: 'restrict' }),
  amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
