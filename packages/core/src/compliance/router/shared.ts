import { implementContract } from '@openora/core/server';
import type {
  AuditWritePort,
  JobQueueAdapter,
  KycAdapter,
  KycWebhookVerifier,
  QueueName,
  RateLimitKey,
  RateLimiterAdapter,
  RealtimeTransport,
} from '@openora/core/contracts';
import { complianceContract } from '../contract/index.js';
import type { KycDeps } from '../service/kyc/deps.js';
import type { RgDeps } from '../service/rg-limit/deps.js';
import type { RgMonitorDeps } from '../service/rg-monitoring/deps.js';
import type { RgSelfDeps } from '../service/rg-self-service/deps.js';
import type { GeoDeps } from '../service/shared/geo-deps.js';

export const RG_SELF_PROTECTION = { allowPendingTwoFactorSetup: true } as const;

export type ComplianceRouterDeps = {
  requireApprovalForDirectKycOverride?: boolean;
  geo: GeoDeps;
  kyc: KycDeps;
  rg: RgDeps;
  rgMonitoring: RgMonitorDeps;
  rgSelfService: RgSelfDeps;
  audit: AuditWritePort;
  kycAdapter: KycAdapter;
  webhookVerifier: KycWebhookVerifier;
  jobQueue: JobQueueAdapter;
  kycDecisionSyncQueue: QueueName;
  limiter: RateLimiterAdapter<RateLimitKey>;
  realtime: RealtimeTransport;
};

export const complianceImplementer = () => implementContract(complianceContract);

export type ComplianceOs = ReturnType<typeof complianceImplementer>;
