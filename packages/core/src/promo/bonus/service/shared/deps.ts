import type {
  WalletReader,
  BonusFundLockCommands,
  AuditWritePort,
  BonusGrantCommands,
  PlayEligibilityPort,
  GrantConcurrencyMode,
  ExchangeRateReader,
  WalletCommands,
  IdentityReader,
  WagerTrackingCommands,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';
import type { Logger } from '../conversion/conversion.types.js';

export type WageringDeps = {
  audit: AuditWritePort;
  wagerTracking?: WagerTrackingCommands;
};

export type GrantDeps = {
  audit: AuditWritePort;
  concurrency: GrantConcurrencyMode;
  rates?: ExchangeRateReader;
};

export type GrantLifecycleDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  playEligibility: PlayEligibilityPort;
  concurrency: GrantConcurrencyMode;
};

export type GrantReaderDeps = {
  drizzle: DrizzleService;
  identity: IdentityReader;
};

export type GrantsSummaryDeps = {
  drizzle: DrizzleService;
};

export type GrantConversionDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  wallet: () => WalletCommands | undefined;
  turnoverOn: boolean;
  logger: Logger;
  identity: Pick<IdentityReader, 'getPlayerIdByUserId'>;
};

export type OfferDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  grants: BonusGrantCommands;
  wallet: WalletReader;
  playEligibility: PlayEligibilityPort;
  logger: {
    error: (context: object, message: string) => void;
    warn: (context: object, message: string) => void;
  };
  concurrency: GrantConcurrencyMode;
  rates: ExchangeRateReader | undefined;
};

export type WeightDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

export type PlayerFundsDeps = {
  drizzle: DrizzleService;
  wallet: Pick<WalletReader, 'getBalances' | 'readTurnover'>;
  locks: Pick<BonusFundLockCommands, 'readLockedFunds'>;
};
