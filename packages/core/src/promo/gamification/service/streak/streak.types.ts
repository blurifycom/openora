import type {
  ExchangeRateReader,
  AuditWritePort,
  IdentityReader,
  BonusGrantCommands,
  PlayEligibilityPort,
  WalletReader,
  DomainEventPayload,
  Uuid,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';
import type { PromoStreakMilestoneGrant } from '../../schema/index.js';

import type { StreakClaimResult } from '../../contract/index.js';
import type { BonusGranted } from '../shared/shared.types.js';

type WarnLogger = { warn: (context: object, message: string) => void };

export type StreakClaimOutcome = StreakClaimResult & {
  granted: BonusGranted[];
};

export type StreakMilestoneReached = DomainEventPayload<'promo.streak.milestone.reached'>;

type ErrorLogger = { error: (context: object, message: string) => void };

export type StreakForfeitActor = { id: Uuid; isAdmin: boolean } | null;

export type StreakGrantView = Pick<
  PromoStreakMilestoneGrant,
  | 'id'
  | 'day'
  | 'amount'
  | 'rolloverMultiplier'
  | 'claimExpiryDays'
  | 'maxBet'
  | 'reachedAt'
  | 'settledAt'
  | 'outcome'
  | 'expiresAt'
>;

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
