import type { DomainEventPayload } from '@openora/core/contracts';

import type { PromoRankTier } from '../../schema/index.js';
import type { RankPeriodKind } from './rank-period-kinds.js';

export type LadderRung = Pick<PromoRankTier, 'id' | 'position' | 'wagerThreshold'>;

export type NetLossPeriod = { kind: RankPeriodKind; periodKey: string };

export type Granted = DomainEventPayload<'promo.bonus.granted'>;

export type Claimable = DomainEventPayload<'promo.rank.reward.claimable'>;

export type RankChanged = DomainEventPayload<'promo.rank.changed'>;

export type PayoutSettings = { currency: string | null; inPlayerCurrency: boolean };

export type Logger = {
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
