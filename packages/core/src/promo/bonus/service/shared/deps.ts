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

export function createGrantDeps(
  audit: AuditWritePort,
  concurrency: GrantConcurrencyMode = 'multiple',
  rates?: ExchangeRateReader,
): GrantDeps {
  return { audit, concurrency, rates };
}

export type GrantLifecycleDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  playEligibility: PlayEligibilityPort;
  concurrency: GrantConcurrencyMode;
};

export function createGrantLifecycleDeps(
  drizzle: DrizzleService,
  audit: AuditWritePort,
  events: EventBus,
  playEligibility: PlayEligibilityPort,
  concurrency: GrantConcurrencyMode = 'multiple',
): GrantLifecycleDeps {
  return { drizzle, audit, events, playEligibility, concurrency };
}

export type GrantReaderDeps = {
  drizzle: DrizzleService;
  identity: IdentityReader;
};

export type GrantsSummaryDeps = {
  drizzle: DrizzleService;
};

export type GrantsFindDeps = {
  drizzle: DrizzleService;
  identity: IdentityReader;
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

type OfferServiceDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  grants: BonusGrantCommands;
  wallet: WalletReader;
  playEligibility: PlayEligibilityPort;
  logger: {
    error: (context: object, message: string) => void;
    warn: (context: object, message: string) => void;
  };
  concurrency?: GrantConcurrencyMode;
  rates?: ExchangeRateReader;
};

export type OfferDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  grants: BonusGrantCommands;
  wallet: WalletReader;
  playEligibility: PlayEligibilityPort;
  logger: OfferServiceDeps['logger'];
  concurrency: GrantConcurrencyMode;
  rates: ExchangeRateReader | undefined;
};

export function createOfferDeps({
  drizzle,
  audit,
  grants,
  wallet,
  playEligibility,
  logger,
  concurrency = 'multiple',
  rates,
}: OfferServiceDeps): OfferDeps {
  return { drizzle, audit, grants, wallet, playEligibility, logger, concurrency, rates };
}

export type WeightDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

export type PlayerFundsDeps = {
  drizzle: DrizzleService;
  wallet: Pick<WalletReader, 'getBalances' | 'readTurnover'>;
  locks: Pick<BonusFundLockCommands, 'readLockedFunds'>;
};
