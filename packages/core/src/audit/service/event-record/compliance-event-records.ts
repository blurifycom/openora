import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const kycAgeCheckRecord = (
  p: DomainEventPayload<
    'compliance.kyc.underage_detected' | 'compliance.kyc.dob_mismatch_detected'
  >,
): EventRecordOverrides => ({
  resourceType: 'player',
  resourceId: p.playerId,
  after: { referenceId: p.referenceId, tier: p.tier },
});

const gameGeoRuleRecord = (
  p: DomainEventPayload<'compliance.game-geo-rule.upserted' | 'compliance.game-geo-rule.deleted'>,
): EventRecordOverrides => ({
  actorType: p.actorId ? 'admin' : 'system',
  actorId: p.actorId,
  resourceType: 'game-geo-rule',
  resourceId: p.ruleId,
  before: p.before,
  after: {
    state: p.after,
    reason: p.reason,
    gameId: p.gameId,
    countryCode: p.countryCode,
  },
});

const providerGeoRuleRecord = (
  p: DomainEventPayload<
    'compliance.provider-geo-rule.upserted' | 'compliance.provider-geo-rule.deleted'
  >,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId,
  resourceType: 'provider-geo-rule',
  resourceId: p.ruleId,
  before: p.before,
  after: {
    state: p.after,
    reason: p.reason,
    providerId: p.providerId,
    countryCode: p.countryCode,
  },
});

const playerLimitRecord = (
  p: DomainEventPayload<'compliance.limit.upserted' | 'compliance.limit.removed'>,
): EventRecordOverrides => ({ actorId: p.playerId, actorType: 'player' });

export const COMPLIANCE_EVENT_RECORDS = {
  'compliance.kyc.updated': (p) => ({
    actorType: p.actorId ? 'admin' : 'system',
    actorId: p.actorId,
    resourceType: 'player',
    resourceId: p.playerId,
    before: { kycStatus: p.previousStatus, tier: p.tier },
    after: {
      kycStatus: p.status,
      tier: p.tier,
      reason: p.reason,
      source: p.source,
    },
  }),
  'compliance.kyc.submitted': (p) => ({
    actorType: 'player',
    actorId: p.playerId,
    resourceType: 'player',
    resourceId: p.playerId,
    after: {
      referenceId: p.referenceId,
      provider: p.provider,
      tier: p.tier,
    },
  }),
  'compliance.kyc.reverify_required': (p) => ({
    resourceType: 'player',
    resourceId: p.playerId,
    after: { reason: p.reason, tier: p.tier },
  }),
  'compliance.kyc.high_risk_signal_detected': (p) => ({
    resourceType: 'player',
    resourceId: p.playerId,
    after: {
      referenceId: p.referenceId,
      tier: p.tier,
      vpnOrTorDetected: p.vpnOrTorDetected,
      dataCenterIpDetected: p.dataCenterIpDetected,
      duplicateDeviceDetected: p.duplicateDeviceDetected,
      highRiskCountryDetected: p.highRiskCountryDetected,
    },
  }),
  'compliance.aml.high_risk_detected': (p) => ({
    resourceType: 'user',
    resourceId: p.userId,
    after: {
      playerId: p.playerId,
      referenceId: p.referenceId,
      source: p.source,
      riskScore: p.riskScore,
      category: p.category,
    },
  }),
  'compliance.kyc.underage_detected': kycAgeCheckRecord,
  'compliance.kyc.dob_mismatch_detected': kycAgeCheckRecord,
  'compliance.geo.access_blocked': (p) => ({
    resourceType: 'geo-access',
    resourceId: p.countryCode,
    result: 'failure',
    after: { countryCode: p.countryCode, reason: p.reason },
  }),
  'compliance.geo.access_redirected': (p) => ({
    resourceType: 'geo-access',
    resourceId: p.countryCode,
    after: { countryCode: p.countryCode, redirectUrl: p.redirectUrl },
  }),
  'compliance.geo-rule.added': (p) => ({
    actorType: p.actorId ? 'admin' : 'system',
    actorId: p.actorId ?? null,
    resourceType: 'geo-rule',
    resourceId: p.countryCode,
    after: { action: p.action },
  }),
  'compliance.game-geo-rule.upserted': gameGeoRuleRecord,
  'compliance.game-geo-rule.deleted': gameGeoRuleRecord,
  'compliance.provider-geo-rule.upserted': providerGeoRuleRecord,
  'compliance.provider-geo-rule.deleted': providerGeoRuleRecord,
  'compliance.limit.upserted': playerLimitRecord,
  'compliance.limit.removed': playerLimitRecord,
} satisfies EventRecordMappers<'compliance'>;
