import type { RgLimitErrorReason, LimitType, User } from '@openora/core/contracts';
import { createDomainError } from '@openora/core/server';
import type { SetPlayerLimitInput } from '../../contract/index.js';
import type { OrderingPeriod } from './limit-ordering-periods.js';
import type { UserLimit } from '../../schema/index.js';

export const UnpriceableLimitCurrencyError = createDomainError<[currency: string | null]>(
  'UnpriceableLimitCurrencyError',
  (currency) =>
    `A limit cannot be set in ${currency}: no exchange rate is available for it right now`,
  { reason: 'currency_not_priceable' satisfies RgLimitErrorReason },
);

export type LimitRaiseNotAllowedData = {
  type: UserLimit['type'];
  period: UserLimit['period'];
  previousAmount: string | null;
  previousMinutes: number | null;
  requestedAmount: string | null;
  requestedMinutes: number | null;
};

export class LimitRaiseNotAllowedError extends Error {
  readonly data: LimitRaiseNotAllowedData;

  constructor(row: UserLimit, input: Pick<SetPlayerLimitInput, 'amount' | 'minutes'>) {
    super(
      'An admin override may only create or lower a player limit; raising one the player controls is not permitted',
    );
    this.name = 'LimitRaiseNotAllowedError';
    this.data = {
      type: row.type,
      period: row.period,
      previousAmount: row.amount,
      previousMinutes: row.minutes,
      requestedAmount: input.amount,
      requestedMinutes: input.minutes,
    };
  }
}

export class LimitTwinCurrencyError extends Error {
  constructor(readonly currency: string) {
    super(
      `This limit has no currency and its slot already holds a ${currency} limit; set the override in another currency`,
    );
    this.name = 'LimitTwinCurrencyError';
  }
}

export type LimitOrderingViolationData = {
  type: LimitType;
  period: OrderingPeriod;
  conflictingPeriod: OrderingPeriod;
  bound: { amount: string; currency: string };
};

export class LimitOrderingViolationError extends Error {
  readonly data: LimitOrderingViolationData;

  constructor(data: LimitOrderingViolationData) {
    super(
      `The ${data.period} ${data.type} limit cannot cross the ${data.conflictingPeriod} bound of ${data.bound.amount} ${data.bound.currency}`,
    );
    this.name = 'LimitOrderingViolationError';
    this.data = data;
  }
}

export class RgLimitCurrencyUnresolvedError extends Error {
  constructor(readonly userId: User['id']) {
    super('This responsible-gambling limit has no currency; an operator fix is required');
    this.name = 'RgLimitCurrencyUnresolvedError';
  }
}
