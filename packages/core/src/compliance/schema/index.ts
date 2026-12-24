import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  integer,
  boolean,
  decimal,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import {
  KYC_STATUSES,
  KYC_TIERS,
  EXCLUSION_KINDS,
  EXCLUSION_STATUSES,
  RG_FLAG_TYPES,
  RG_FLAG_STATUSES,
  geoRuleActions,
  GEO_RULE_ADMIN_SOURCE,
  limitTypes,
  limitPeriods,
  LIMIT_CHANGE_KINDS,
  MONEY_SCALE,
  MONEY_PRECISION,
  KycCheckResultSchema,
} from '@openora/core/contracts';
import { zodJsonb } from '@openora/core/server';
import * as z from 'zod';
import { KYC_DOCUMENT_TYPES, KYC_TRIGGERED_BY } from '../contract/shared.js';
import { KycRiskSignalsSchema } from '../contract/kyc.js';
import type { RgFlagDetail } from '../contract/rg-monitoring.js';

export * from './kyc-submission-claim.js';
export * from './kyc-unapplied-decision.js';

export const kycVerificationStatus = pgEnum('kyc_verification_status', KYC_STATUSES);
export const kycVerificationTier = pgEnum('kyc_verification_tier', KYC_TIERS);
export const kycTriggeredBy = pgEnum('kyc_triggered_by', KYC_TRIGGERED_BY);
export const rgExclusionKind = pgEnum('rg_exclusion_kind', EXCLUSION_KINDS);
export const rgExclusionStatus = pgEnum('rg_exclusion_status', EXCLUSION_STATUSES);
export const rgFlagType = pgEnum('rg_flag_type', RG_FLAG_TYPES);
export const rgFlagStatus = pgEnum('rg_flag_status', RG_FLAG_STATUSES);
export const limitChangeKind = pgEnum('limit_change_kind', LIMIT_CHANGE_KINDS);

export const SESSION_LIMIT_CURRENCY = 'SESSION';

export const userLimit = pgTable(
  'user_limit',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    type: text({ enum: limitTypes }).notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    minutes: integer(),
    currency: text(),
    period: text({ enum: limitPeriods }).notNull(),
    pendingKind: limitChangeKind(),
    pendingAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    pendingMinutes: integer(),
    pendingCurrency: text(),
    pendingRequestedAt: timestamp({ withTimezone: true }),
    pendingEffectiveAt: timestamp({ withTimezone: true }),
    pendingExpiresAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('user_limit_user_id_type_period_currency_key').on(
      t.userId,
      t.type,
      t.period,
      t.currency,
    ),
    index('user_limit_pending_expires_at_idx').on(t.pendingExpiresAt),
    index('user_limit_updated_at_idx').on(t.updatedAt),
    index('user_limit_session_user_id_idx')
      .on(t.userId)
      .where(sql`${t.type} = 'session' and ${t.period} = 'session' and ${t.minutes} is not null`),
  ],
);

export const rgLimitVersion = pgTable(
  'rg_limit_version',
  {
    userId: uuid().primaryKey(),
    version: integer().notNull(),
    sessionStartedAt: timestamp({ withTimezone: true }),
    sessionEndsAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('rg_limit_version_signed_in_user_id_idx')
      .on(t.userId)
      .where(sql`${t.sessionStartedAt} is not null`),
  ],
);

export const countryRule = pgTable('geo_rule', {
  id: uuid().primaryKey().defaultRandom(),
  countryCode: text().notNull().unique('geo_rule_country_code_unique'),
  action: text({ enum: geoRuleActions }).notNull(),
  redirectIp: boolean().notNull().default(false),
  mirrorUrl: text(),
  kycRequired: boolean().notNull().default(true),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }),
  updatedBy: uuid(),
});

export const GLOBAL_KYC_ENABLED_DEFAULT = true;
export const GLOBAL_KYC_CUMULATIVE_DEPOSIT_THRESHOLD_DEFAULT = '10000';

export const globalKycConfig = pgTable('global_kyc_config', {
  id: uuid().primaryKey().defaultRandom(),
  singletonKey: text().notNull().unique('global_kyc_config_singleton_key_unique').default('global'),
  enabled: boolean().notNull().default(GLOBAL_KYC_ENABLED_DEFAULT),
  withdrawalThreshold: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
  cumulativeDepositThreshold: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
    .notNull()
    .default(GLOBAL_KYC_CUMULATIVE_DEPOSIT_THRESHOLD_DEFAULT),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }),
  updatedBy: uuid(),
});

export const gameGeoRule = pgTable(
  'game_geo_rule',
  {
    id: uuid().primaryKey().defaultRandom(),
    gameId: uuid().notNull(),
    countryCode: text().notNull(),
    reason: text().notNull(),
    source: text().notNull().default(GEO_RULE_ADMIN_SOURCE),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('game_geo_rule_game_id_country_code_key').on(t.gameId, t.countryCode),
    index('game_geo_rule_country_code_idx').on(t.countryCode),
  ],
);

export const providerGeoRule = pgTable(
  'provider_geo_rule',
  {
    id: uuid().primaryKey().defaultRandom(),
    providerId: uuid().notNull(),
    countryCode: text().notNull(),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('provider_geo_rule_provider_id_country_code_key').on(t.providerId, t.countryCode),
    index('provider_geo_rule_country_code_idx').on(t.countryCode),
  ],
);

export const kycVerification = pgTable(
  'kyc_verification',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    provider: text().notNull(),
    referenceId: text().notNull(),
    tier: kycVerificationTier().notNull().default('basic'),
    status: kycVerificationStatus().notNull(),
    documentTypes: jsonb().$type<(typeof KYC_DOCUMENT_TYPES)[number][]>().notNull().default([]),
    decisionReason: text(),
    riskSignals: zodJsonb(KycRiskSignalsSchema, 'kyc_verification.risk_signals', {
      severity: 'error',
    })(),
    checks: zodJsonb(z.array(KycCheckResultSchema), 'kyc_verification.checks', {
      severity: 'error',
    })(),
    triggeredBy: kycTriggeredBy().notNull(),
    triggerDeposits: decimal({ precision: 18, scale: 2 }),
    decisionReceivedAt: timestamp({ withTimezone: true }),
    submittedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('kyc_verification_user_id_tier_created_at_idx').on(t.userId, t.tier, t.createdAt),
    uniqueIndex('kyc_verification_user_id_reference_id_tier_key').on(
      t.userId,
      t.referenceId,
      t.tier,
    ),
    index('kyc_verification_status_idx').on(t.status),
    index('kyc_verification_reference_id_idx').on(t.referenceId),
  ],
);

export const rgExclusion = pgTable(
  'rg_exclusion',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    kind: rgExclusionKind().notNull(),
    status: rgExclusionStatus().notNull().default('active'),
    reason: text().notNull(),
    isPermanent: boolean().notNull().default(false),
    startsAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }),
    liftedAt: timestamp({ withTimezone: true }),
    liftedReason: text(),
    liftedBy: uuid(),
    createdBy: uuid().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('rg_exclusion_user_id_status_idx').on(t.userId, t.status),
    index('rg_exclusion_kind_status_idx').on(t.kind, t.status),
    uniqueIndex('rg_exclusion_active_kind_key')
      .on(t.userId, t.kind)
      .where(sql`${t.status} = 'active'`),
  ],
);

export const rgFlag = pgTable(
  'rg_flag',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    flagType: rgFlagType().notNull(),
    limitType: text(),
    detail: jsonb()
      .$type<RgFlagDetail>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: rgFlagStatus().notNull().default('active'),
    flaggedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    clearedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('rg_flag_status_flagged_at_idx').on(t.status, t.flaggedAt),
    index('rg_flag_user_id_idx').on(t.userId),
    index('rg_flag_flag_type_idx').on(t.flagType),
    uniqueIndex('rg_flag_active_user_id_flag_type_limit_type_key')
      .on(t.userId, t.flagType, sql`coalesce(${t.limitType}, '')`)
      .where(sql`${t.status} = 'active'`),
  ],
);

export type UserLimit = typeof userLimit.$inferSelect;
export type CountryRuleRow = typeof countryRule.$inferSelect;
export type GlobalKycConfigRow = typeof globalKycConfig.$inferSelect;
export type GameGeoRuleRow = typeof gameGeoRule.$inferSelect;
export type ProviderGeoRuleRow = typeof providerGeoRule.$inferSelect;
export type KycVerificationRow = typeof kycVerification.$inferSelect;
export type RgExclusionRow = typeof rgExclusion.$inferSelect;
export type RgFlag = typeof rgFlag.$inferSelect;
