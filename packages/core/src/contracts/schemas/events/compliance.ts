import * as z from 'zod';
import { TimestampSchema, UuidSchema } from '../common.js';
import {
  GEO_RULE_ADMIN_SOURCE,
  GeoRuleActionSchema,
  GeoRuleSourceSchema,
  NonEmptyReasonSchema,
} from '../compliance.js';
import { RgLimitsSnapshotSchema } from '../ledger.js';
import { CountryCodeSchema } from '../igaming-config.js';
import { KycStatusSchema, KycStatusSourceSchema, KycTierSchema } from '../player.js';
import { authContextBase, projectionRepairRequest, gameBulkEventBase } from './shared.js';

const gameGeoRuleEventState = z.object({
  id: UuidSchema,
  gameId: UuidSchema,
  countryCode: CountryCodeSchema,
  reason: NonEmptyReasonSchema,
  source: GeoRuleSourceSchema.default(GEO_RULE_ADMIN_SOURCE),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

const providerGeoRuleEventState = gameGeoRuleEventState
  .omit({ gameId: true, source: true })
  .extend({ providerId: UuidSchema });

export const KycStatusUpdatedSchema = z.object({
  userId: UuidSchema,
  playerId: UuidSchema.nullable(),
  actorId: UuidSchema.nullable(),
  status: KycStatusSchema,
  previousStatus: KycStatusSchema,
  reason: z.string().nullable(),
  source: KycStatusSourceSchema,
  auditRecorded: z.literal(true).optional(),
  tier: KycTierSchema.default('basic'),
});

export const rgLimitsProjectionEvents = {
  'compliance.rg_limits.changed': RgLimitsSnapshotSchema,
  'compliance.rg_limits.repair_requested': projectionRepairRequest,
} as const;

export const complianceGeoEvents = {
  'compliance.geo-rule.added': authContextBase.extend({
    countryCode: CountryCodeSchema,
    action: GeoRuleActionSchema,
    actorId: UuidSchema.optional(),
  }),

  'compliance.geo.access_blocked': authContextBase.extend({
    countryCode: CountryCodeSchema.nullable(),
    reason: z.string(),
  }),
  'compliance.geo.access_redirected': authContextBase.extend({
    countryCode: CountryCodeSchema,
    redirectUrl: z.string(),
  }),

  'compliance.game-geo-rule.upserted': authContextBase.extend({
    ruleId: UuidSchema,
    gameId: UuidSchema,
    countryCode: CountryCodeSchema,
    reason: NonEmptyReasonSchema,
    before: gameGeoRuleEventState.nullable(),
    after: gameGeoRuleEventState,
    actorId: UuidSchema.nullable(),
    auditRecorded: z.literal(true).optional(),
  }),

  'compliance.game-geo-rule.deleted': authContextBase.extend({
    ruleId: UuidSchema,
    gameId: UuidSchema,
    countryCode: CountryCodeSchema,
    reason: NonEmptyReasonSchema,
    before: gameGeoRuleEventState,
    after: z.null(),
    actorId: UuidSchema.nullable(),
    auditRecorded: z.literal(true).optional(),
  }),

  'compliance.game-geo-rules.bulk_updated': gameBulkEventBase.extend({
    operation: z.enum(['restrict', 'unrestrict']),
    countryCode: CountryCodeSchema,
    reason: NonEmptyReasonSchema,
    changedGameIds: z.array(UuidSchema),
  }),

  'compliance.provider-geo-rule.upserted': authContextBase.extend({
    ruleId: UuidSchema,
    providerId: UuidSchema,
    countryCode: CountryCodeSchema,
    reason: NonEmptyReasonSchema,
    before: providerGeoRuleEventState.nullable(),
    after: providerGeoRuleEventState,
    actorId: UuidSchema,
  }),

  'compliance.provider-geo-rule.deleted': authContextBase.extend({
    ruleId: UuidSchema,
    providerId: UuidSchema,
    countryCode: CountryCodeSchema,
    reason: NonEmptyReasonSchema,
    before: providerGeoRuleEventState,
    after: z.null(),
    actorId: UuidSchema,
  }),

  'compliance.limit.upserted': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    limitId: UuidSchema,
  }),
  'compliance.limit.removed': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    limitId: UuidSchema,
  }),
} as const;

export const kycAmlEvents = {
  'compliance.kyc.updated': KycStatusUpdatedSchema,

  'compliance.kyc.submitted': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    referenceId: z.string(),
    provider: z.string(),
    tier: KycTierSchema.default('basic'),
  }),

  'compliance.kyc.reverify_required': z.object({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    reason: z.string(),
    tier: KycTierSchema.default('basic'),
  }),

  'compliance.kyc.high_risk_signal_detected': z.object({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    referenceId: z.string(),
    vpnOrTorDetected: z.boolean(),
    dataCenterIpDetected: z.boolean(),
    duplicateDeviceDetected: z.boolean(),
    highRiskCountryDetected: z.boolean(),
    tier: KycTierSchema.default('basic'),
  }),

  'compliance.kyc.underage_detected': z.object({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    referenceId: z.string(),
    tier: KycTierSchema,
  }),

  'compliance.kyc.dob_mismatch_detected': z.object({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    referenceId: z.string(),
    tier: KycTierSchema,
  }),

  'compliance.aml.high_risk_detected': z.object({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    referenceId: z.string().min(1).max(200),
    source: z.string().min(1).max(100),
    riskScore: z
      .string()
      .regex(/^\d{1,10}(\.\d{1,8})?$/)
      .nullable(),
    category: z.string().min(1).max(200).nullable(),
  }),
} as const;
