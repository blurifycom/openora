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
  cumulativeDepositReKycTrigger,
} from './cumulative-deposit-re-kyc-trigger.js';

export const kycLogger = createLogger('compliance-kyc');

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

export const createKycDeps = ({
  reKycTrigger = cumulativeDepositReKycTrigger,
  ...deps
}: Omit<KycDeps, 'reKycTrigger'> & Partial<Pick<KycDeps, 'reKycTrigger'>>): KycDeps => ({
  ...deps,
  reKycTrigger,
});
