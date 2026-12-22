import type {
  PlatformConfig,
  PaymentProviderRegistry,
  AuditWritePort,
} from '@openora/core/contracts';
import { createLogger, type DrizzleService } from '@openora/core/server';

export const logger = createLogger('wallet-custody-sweep');

export const IN_FLIGHT_STATUSES = ['pending', 'processing', 'unknown'] as const;

export type SweepConfig = NonNullable<NonNullable<PlatformConfig['wallet']>['sweep']>;

export type SweepCycleSummary = {
  considered: number;
  swept: number;
  skippedDust: number;
  skippedFee: number;
  skippedCeiling: number;
  inFlight: number;
  failed: number;
  unknown: number;
};

export type CustodySweepServiceDeps = {
  drizzle: DrizzleService;
  paymentProviders: PaymentProviderRegistry;
  audit: AuditWritePort;
  platformConfig?: PlatformConfig;
};

export type CustodySweepDeps = {
  drizzle: DrizzleService;
  paymentProviders: PaymentProviderRegistry;
  audit: AuditWritePort;
  platformConfig?: PlatformConfig;
};
