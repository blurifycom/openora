import type {
  AuditWritePort,
  KycAdapter,
  KycStatusWriter,
  IdentityReader,
  PlatformConfig,
  ExchangeRateReader,
  WalletReader,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type EventBus } from '@openora/core/server';
import {
  type ReKycTrigger,
  CumulativeDepositReKycTrigger,
} from './cumulative-deposit-re-kyc-trigger.js';

export const logger = createLogger('compliance-kyc');

export type KycVerificationDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  kycAdapter: KycAdapter;
  statusWriter: KycStatusWriter;
  identityReader: IdentityReader;
  platformConfig?: PlatformConfig;
  reKycTrigger?: ReKycTrigger;
  exchangeRateReader?: ExchangeRateReader;
  walletReader: WalletReader;
};

export type KycDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  kycAdapter: KycAdapter;
  statusWriter: KycStatusWriter;
  identityReader: IdentityReader;
  platformConfig?: PlatformConfig;
  reKycTrigger: ReKycTrigger;
  exchangeRateReader?: ExchangeRateReader;
  walletReader: WalletReader;
};

export function createKycDeps(deps: KycVerificationDeps): KycDeps {
  return {
    drizzle: deps.drizzle,
    events: deps.events,
    audit: deps.audit,
    kycAdapter: deps.kycAdapter,
    statusWriter: deps.statusWriter,
    identityReader: deps.identityReader,
    platformConfig: deps.platformConfig,
    reKycTrigger: deps.reKycTrigger ?? new CumulativeDepositReKycTrigger(),
    exchangeRateReader: deps.exchangeRateReader,
    walletReader: deps.walletReader,
  };
}
