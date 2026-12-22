import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  decimal,
  timestamp,
  index,
  check,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { RAKEBACK_BASES } from '@openora/core/contracts';
import { RAKEBACK_ACCRUAL_STATUSES, RAKEBACK_CLAIM_OUTCOMES } from '../contract/index.js';
import { moneyColumn, percent } from './shared.js';
import { promoStreakRakebackModeEnum } from './streak.js';

export const promoRakebackBasisEnum = pgEnum('promo_rakeback_basis', RAKEBACK_BASES);

export const promoRakebackAccrualStatusEnum = pgEnum(
  'promo_rakeback_accrual_status',
  RAKEBACK_ACCRUAL_STATUSES,
);

export const promoRakebackClaimOutcomeEnum = pgEnum(
  'promo_rakeback_claim_outcome',
  RAKEBACK_CLAIM_OUTCOMES,
);

export const promoRakebackAccrual = pgTable(
  'promo_rakeback_accrual',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    currency: text().notNull(),
    amount: moneyColumn().notNull(),
    stake: moneyColumn().notNull(),
    rolledBackStake: moneyColumn().notNull().default('0'),
    basis: promoRakebackBasisEnum().notNull(),
    rtp: decimal({ precision: 19, scale: 18 }),
    ratePercent: percent().notNull(),
    boostPercent: percent().notNull(),
    streakMode: promoStreakRakebackModeEnum(),
    streakPercent: percent(),
    gameId: text(),
    providerGameKey: text(),
    providerName: text(),
    externalRoundId: text(),
    status: promoRakebackAccrualStatusEnum().notNull().default('accrued'),
    claimId: uuid().references(() => promoRakebackClaim.id),
    voidedBy: uuid(),
    voidReason: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('promo_rakeback_accrual_user_id_status_idx').on(t.userId, t.status),
    index('promo_rakeback_accrual_round_idx').on(
      t.userId,
      t.providerName,
      t.currency,
      t.externalRoundId,
    ),
    index('promo_rakeback_accrual_claim_id_idx').on(t.claimId),
    index('promo_rakeback_accrual_unclaimed_idx')
      .on(t.currency, t.userId)
      .where(sql`${t.status} = 'accrued'`),
    index('promo_rakeback_accrual_created_at_idx').on(t.createdAt, t.id),
    index('promo_rakeback_accrual_claimed_settled_at_idx')
      .on(t.settledAt)
      .where(sql`${t.status} = 'claimed'`),
    check(
      'promo_rakeback_accrual_bounds',
      sql`${t.amount} > 0 AND ${t.stake} >= 0 AND ${t.rolledBackStake} >= 0 AND ${t.rolledBackStake} <= ${t.stake} AND (${t.rtp} is null OR (${t.rtp} > 0 AND ${t.rtp} <= 1))`,
    ),
    check(
      'promo_rakeback_accrual_streak',
      sql`(${t.streakMode} is null) = (${t.streakPercent} is null)`,
    ),
    check(
      'promo_rakeback_accrual_settlement',
      sql`(${t.claimId} is null OR ${t.status} = 'claimed')
        AND (${t.status} = 'voided') = (${t.voidReason} is not null)`,
    ),
  ],
);

export type PromoRakebackAccrual = typeof promoRakebackAccrual.$inferSelect;

export const promoRakebackClaim = pgTable(
  'promo_rakeback_claim',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    idempotencyKey: text().notNull(),
    outcome: promoRakebackClaimOutcomeEnum().notNull(),
    settledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('promo_rakeback_claim_user_id_idempotency_key_idx').on(t.userId, t.idempotencyKey),
  ],
);

export type PromoRakebackClaim = typeof promoRakebackClaim.$inferSelect;

export const promoRakebackClaimPayout = pgTable(
  'promo_rakeback_claim_payout',
  {
    id: uuid().primaryKey().defaultRandom(),
    claimId: uuid()
      .notNull()
      .references(() => promoRakebackClaim.id),
    userId: uuid().notNull(),
    currency: text().notNull(),
    amount: moneyColumn().notNull(),
    transactionId: uuid().notNull(),
  },
  (t) => [
    uniqueIndex('promo_rakeback_claim_payout_claim_id_currency_idx').on(t.claimId, t.currency),
    index('promo_rakeback_claim_payout_user_id_currency_idx').on(t.userId, t.currency),
    check('promo_rakeback_claim_payout_amount_positive', sql`${t.amount} > 0`),
  ],
);
