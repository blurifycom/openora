import type {
  PaymentProviderRegistry,
  AuditWritePort,
  IdentityReader,
  PlatformConfig,
  RgLimitsPort,
  MessageBrokerAdapter,
} from '@openora/core/contracts';
import { createLogger, type DrizzleService, type EventBus } from '@openora/core/server';
import { DEFAULT_LEDGER_BASELINE_GRACE_SECONDS } from '../ledger-invariant/default-cut.js';
import type { WalletDeps } from '../shared/deps.js';
import type { ProjectionDriftCheck } from './projection-drift-check.js';

export const reconciliationLogger = createLogger('wallet-reconciliation');

export type ReconciliationServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  wallet: WalletDeps;
  paymentProviders: PaymentProviderRegistry;
  audit: AuditWritePort;
  identityReader: IdentityReader;
  platformConfig?: PlatformConfig;
  rgLimits?: RgLimitsPort;
  projectionChecks?: readonly ProjectionDriftCheck[];
  broker?: Pick<MessageBrokerAdapter, 'deadLetters'>;
  ledgerBaselineGraceSeconds?: number;
};

export type ReconciliationDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  wallet: WalletDeps;
  paymentProviders: PaymentProviderRegistry;
  audit: AuditWritePort;
  identityReader: IdentityReader;
  platformConfig?: PlatformConfig;
  rgLimits?: RgLimitsPort;
  projectionChecks: readonly ProjectionDriftCheck[];
  broker?: Pick<MessageBrokerAdapter, 'deadLetters'>;
  ledgerBaselineGraceSeconds: number;
};

export function createReconciliationDeps({
  drizzle,
  events,
  wallet,
  paymentProviders,
  audit,
  identityReader,
  platformConfig,
  rgLimits,
  projectionChecks = [],
  broker,
  ledgerBaselineGraceSeconds = DEFAULT_LEDGER_BASELINE_GRACE_SECONDS,
}: ReconciliationServiceDeps): ReconciliationDeps {
  if (!Number.isFinite(ledgerBaselineGraceSeconds) || ledgerBaselineGraceSeconds < 0) {
    throw new RangeError(
      `ledgerBaselineGraceSeconds must be a finite number of seconds, zero or more: got ${ledgerBaselineGraceSeconds}`,
    );
  }
  return {
    drizzle,
    events,
    wallet,
    paymentProviders,
    audit,
    identityReader,
    platformConfig,
    rgLimits,
    projectionChecks,
    broker,
    ledgerBaselineGraceSeconds,
  };
}
