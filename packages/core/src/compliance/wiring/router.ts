import {
  AUDIT_WRITER,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  JOB_QUEUE,
  KYC_ADAPTER,
  KYC_WEBHOOK_VERIFIER,
  RATE_LIMITER,
  REALTIME_TRANSPORT,
  RG_LIMIT_LEDGER,
  defaultResponsibleGamingConfig,
} from '@openora/core/contracts';
import { ADMIN_GUARD, DRIZZLE, EVENT_BUS } from '@openora/core/server';
import { geoDepsOf } from './geo.js';
import { KYC_DECISION_SYNC_QUEUE, kycDepsOf } from './kyc.js';
import { rgDepsOf, rgLimitsOwnerOf } from './rg-limits.js';
import { rgMonitorDepsOf } from './rg-monitoring.js';
import { platformConfigOf, type ComplianceContainer, type ComplianceRuntime } from './shared.js';

export const complianceRuntimeOf = (
  c: ComplianceContainer,
  { ownsLimits }: { ownsLimits: boolean },
): ComplianceRuntime => ({
  geo: geoDepsOf(c),
  kyc: kycDepsOf(c),
  selfService: {
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    rg: rgDepsOf(c),
    monitoring: rgMonitorDepsOf(c),
    identityReader: c.get(IDENTITY_READER),
    config: platformConfigOf(c)?.responsibleGambling ?? defaultResponsibleGamingConfig,
    rates: c.get(EXCHANGE_RATE_READER),
  },
  jobQueue: c.get(JOB_QUEUE),
  realtime: c.get(REALTIME_TRANSPORT),
  heartbeat: () => c.get(RG_LIMIT_LEDGER).heartbeat(),
  limitsOwner: ownsLimits ? rgLimitsOwnerOf(c) : null,
});

export const complianceRouterDepsOf = (
  c: ComplianceContainer,
  { geo, kyc, selfService, jobQueue, realtime }: ComplianceRuntime,
) => ({
  geo,
  kyc,
  rg: selfService.rg,
  rgMonitoring: selfService.monitoring,
  rgSelfService: selfService,
  jobQueue,
  realtime,
  adminGuard: c.get(ADMIN_GUARD),
  audit: c.get(AUDIT_WRITER),
  kycAdapter: c.get(KYC_ADAPTER),
  webhookVerifier: c.get(KYC_WEBHOOK_VERIFIER),
  kycDecisionSyncQueue: KYC_DECISION_SYNC_QUEUE,
  limiter: c.get(RATE_LIMITER),
  requireApprovalForDirectKycOverride:
    platformConfigOf(c)?.kyc?.requireApprovalForDirectOverride ?? false,
});
