import type {
  ExchangeRateReader,
  AuditWritePort,
  WalletCommands,
  LedgerPlayEligibilityPort,
  RgExclusionReader,
  IdentityReader,
  RankPeriodicBasis,
  BonusGrantCommands,
  PlayEligibilityPort,
  WalletReader,
  RankProgressBasis,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';
import { DEFAULT_SETTINGS } from '../rakeback/default-settings.js';
import type { RakebackSettings } from '../rakeback/rakeback.types.js';
import type { ErrorLogger, WarnLogger } from '../streak/streak.types.js';

import type { Logger } from '../rank/rank.types.js';

export type PlayerRankReaderDeps = {
  drizzle: DrizzleService;
};

export type RankDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  audit: AuditWritePort;
  logger: { warn: (context: object, message: string) => void };
  periodicBasis: RankPeriodicBasis;
  progressBasis: RankProgressBasis;
};

export function createRankDeps(
  drizzle: DrizzleService,
  rates: ExchangeRateReader,
  audit: AuditWritePort,
  logger: { warn: (context: object, message: string) => void },
  periodicBasis: RankPeriodicBasis = 'flat',
  progressBasis: RankProgressBasis = 'total',
): RankDeps {
  return { drizzle, rates, audit, logger, periodicBasis, progressBasis };
}

export type RankAdminDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  periodicBasis: RankPeriodicBasis;
};

export function createRankAdminDeps(
  drizzle: DrizzleService,
  audit: AuditWritePort,
  periodicBasis: RankPeriodicBasis = 'flat',
): RankAdminDeps {
  return { drizzle, audit, periodicBasis };
}

export type RankPayoutDeps = {
  drizzle: DrizzleService;
  grants: BonusGrantCommands | undefined;
  eligibility: LedgerPlayEligibilityPort | undefined;
  rates: ExchangeRateReader;
  wallet: WalletReader;
  events: EventBus;
  logger: Logger;
  periodicBasis: RankPeriodicBasis;
};

export function createRankPayoutDeps(
  drizzle: DrizzleService,
  grants: BonusGrantCommands | undefined,
  eligibility: LedgerPlayEligibilityPort | undefined,
  rates: ExchangeRateReader,
  wallet: WalletReader,
  events: EventBus,
  logger: Logger,
  periodicBasis: RankPeriodicBasis = 'flat',
): RankPayoutDeps {
  return { drizzle, grants, eligibility, rates, wallet, events, logger, periodicBasis };
}

export type RankRewardClaimDeps = {
  drizzle: DrizzleService;
  wallet: WalletCommands | undefined;
  eligibility: LedgerPlayEligibilityPort | undefined;
  exclusions: RgExclusionReader | undefined;
  audit: AuditWritePort;
  events: EventBus;
  logger: { info: (context: object, message: string) => void };
  identity: IdentityReader;
};

export type StreakServiceDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  logger: WarnLogger;
  audit: AuditWritePort;
  identity: IdentityReader;
};

export type StreakPayoutDeps = {
  drizzle: DrizzleService;
  grants: BonusGrantCommands | undefined;
  eligibility: PlayEligibilityPort | undefined;
  rates: ExchangeRateReader;
  walletReader: WalletReader;
  audit: AuditWritePort;
  events: EventBus;
  logger: ErrorLogger;
};

export type StreakAdminDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

export type RaceDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  logger: { warn: (context: object, message: string) => void };
  identity: IdentityReader;
};

export type RaceAdminDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
};

export type RankChallengeDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  logger: { warn: (context: object, message: string) => void };
  identity: IdentityReader;
};

export type RankChallengeAdminDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  identity: IdentityReader;
};

export type RakebackDeps = {
  getWallet: () => WalletCommands | undefined;
  logger: { warn: (context: object, message: string) => void };
  audit: Pick<AuditWritePort, 'recordManyInTransaction'>;
  settings: RakebackSettings;
  periodicBasis: RankPeriodicBasis;
};

export function createRakebackDeps(
  getWallet: () => WalletCommands | undefined,
  logger: { warn: (context: object, message: string) => void },
  audit: Pick<AuditWritePort, 'recordManyInTransaction'>,
  settings: RakebackSettings = DEFAULT_SETTINGS,
  periodicBasis: RankPeriodicBasis = 'flat',
): RakebackDeps {
  return { getWallet, logger, audit, settings, periodicBasis };
}

export type RakebackClaimDeps = {
  drizzle: DrizzleService;
  wallet: WalletCommands | undefined;
  eligibility: LedgerPlayEligibilityPort | undefined;
  exclusions: RgExclusionReader | undefined;
  rates: ExchangeRateReader;
  referenceCurrency: string;
  claimMinimum: string;
  audit: AuditWritePort;
  events: EventBus | undefined;
  logger: { info: (context: object, message: string) => void };
  identity: IdentityReader;
};

export type RakebackLiabilityDeps = {
  drizzle: DrizzleService;
};

export type RakebackAdminDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader;
  audit: AuditWritePort;
  referenceCurrency: string;
};
