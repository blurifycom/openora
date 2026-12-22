import type { PromoStreakMilestoneGrant } from '../../schema/index.js';

import type { DomainEventPayload, Uuid } from '@openora/core/contracts';
import type { StreakClaimResult } from '../../contract/index.js';

export type WarnLogger = { warn: (context: object, message: string) => void };

export type Granted = DomainEventPayload<'promo.bonus.granted'>;

export type StreakClaimOutcome = StreakClaimResult & {
  granted: Granted[];
};

export type StreakMilestoneReached = DomainEventPayload<'promo.streak.milestone.reached'>;

export type ErrorLogger = { error: (context: object, message: string) => void };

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
