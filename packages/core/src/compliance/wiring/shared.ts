import {
  PLATFORM_CONFIG,
  resolveExchangeRatePivot,
  type JobQueueAdapter,
  type RealtimeTransport,
} from '@openora/core/contracts';
import {
  createLogger,
  optionalPort,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import type { KycDeps } from '../service/kyc/deps.js';
import type { RgSelfDeps } from '../service/rg-self-service/deps.js';
import type { GeoDeps } from '../service/shared/geo-deps.js';

export type ComplianceContainer = TypedContainer<CoreTokenCatalog>;
export type CompliancePluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

export type RgLimitsOwner = {
  republish: (userIds: readonly string[]) => Promise<string[]>;
  republishSession: (userId: string) => Promise<void>;
  healRecent: () => Promise<number>;
};

export type ComplianceRuntime = {
  geo: GeoDeps;
  kyc: KycDeps;
  selfService: RgSelfDeps;
  jobQueue: JobQueueAdapter;
  realtime: RealtimeTransport;
  heartbeat: () => Promise<void>;
  limitsOwner: RgLimitsOwner | null;
};

export type ComplianceRuntimeReader = () => ComplianceRuntime | null;

export const complianceLogger = createLogger('compliance');

export const platformConfigOf = (c: ComplianceContainer) => optionalPort(c, PLATFORM_CONFIG);

export const pivotCurrencyOf = (c: ComplianceContainer) =>
  resolveExchangeRatePivot(platformConfigOf(c)?.exchangeRate);

export function startedRuntime(runtime: ComplianceRuntimeReader): ComplianceRuntime {
  const started = runtime();
  if (!started) {
    throw new Error('compliance: work arrived before its router was built');
  }
  return started;
}
