import type {
  ExchangeRateReader,
  AuditWritePort,
  WalletCommands,
  LedgerPlayEligibilityPort,
  RgExclusionReader,
  IdentityReader,
  RankPeriodicBasis,
  BonusGrantCommands,
  WalletReader,
  RankProgressBasis,
  DomainEventPayload,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';

import type { PromoRankTier } from '../../schema/index.js';
import type { RankPeriodKind } from './rank-period-kinds.js';

export type LadderRung = Pick<PromoRankTier, 'id' | 'position' | 'wagerThreshold'>;

export type NetLossPeriod = { kind: RankPeriodKind; periodKey: string };

export type Claimable = DomainEventPayload<'promo.rank.reward.claimable'>;

export type RankChanged = DomainEventPayload<'promo.rank.changed'>;

export type PayoutSettings = { currency: string | null; inPlayerCurrency: boolean };

type Logger = {
  info: (context: object, message: string) => void;
  warn: (context: object, message: string) => void;
  error: (context: object, message: string) => void;
};

export type PeriodEarnings = {
  margin: string;
  edgePercent: string | null;
  netLoss: string;
  netLossPercent: string | null;
  cap: string | null;
};

export type Claimed = DomainEventPayload<'promo.rank.reward.claimed'>;

export type PaidOutcome = Claimed['outcome'];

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

export type RankAdminDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  periodicBasis: RankPeriodicBasis;
};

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
