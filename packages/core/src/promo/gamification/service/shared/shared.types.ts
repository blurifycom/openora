import type { DomainEventPayload, Uuid, IdentityReader } from '@openora/core/contracts';
import type { StreakRakebackMilestone, RankRewardClaimBlocker } from '../../contract/index.js';

import type { EventBus } from '@openora/core/server';

export type CashCredit = {
  userId: Uuid;
  amount: string;
  currency: string;
  transactionId: string | null;
};

export type CashCreditAnnouncer = { events: EventBus; identity: IdentityReader };

export type CashClaimBlocker = RankRewardClaimBlocker;

export type StreakRate = Pick<
  StreakRakebackMilestone,
  'unrankedRatePercent' | 'rankedUpliftPercent'
>;

export type BonusGranted = DomainEventPayload<'promo.bonus.granted'>;
