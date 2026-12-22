import { and, eq, inArray } from 'drizzle-orm';
import type { User, LimitType, ExchangeRateReader } from '@openora/core/contracts';
import { foldAsync, moneyCompare } from '@openora/core/server';
import { userLimit } from '../../schema/index.js';
import { LIMIT_ORDERING_PERIODS, type OrderingPeriod } from './limit-ordering-periods.js';
import { LimitOrderingViolationError } from './rg-limit.errors.js';
import type { DrizzleTx } from '@openora/core/server';
import type { UserLimit } from '../../schema/index.js';

type LimitValue = { amount: string; currency: string };

type PeriodBound = { period: OrderingPeriod; own: LimitValue; compare: string };

export async function assertLimitOrdering(
  tx: DrizzleTx,
  rates: ExchangeRateReader,
  {
    userId,
    type,
    period: changedPeriod,
    value,
  }: { userId: User['id']; type: LimitType; period: UserLimit['period']; value: LimitValue },
): Promise<void> {
  if (type === 'session' || !isOrderingPeriod(changedPeriod)) {
    return;
  }
  const violation = (conflictingPeriod: OrderingPeriod, bound: LimitValue) =>
    new LimitOrderingViolationError({ type, period: changedPeriod, conflictingPeriod, bound });
  const siblings = await tx
    .select()
    .from(userLimit)
    .where(
      and(
        eq(userLimit.userId, userId),
        eq(userLimit.type, type),
        inArray(userLimit.period, LIMIT_ORDERING_PERIODS),
      ),
    );
  const siblingValues = siblings.flatMap(({ period, amount, currency }) =>
    isOrderingPeriod(period) && period !== changedPeriod && amount !== null && currency !== null
      ? [{ period, own: { amount, currency } }]
      : [],
  );
  const bounds = await foldAsync(siblingValues, {
    seed: [{ period: changedPeriod, own: value, compare: value.amount }] as PeriodBound[],
    step: async (done, { period, own }) => {
      const compare =
        own.currency === value.currency
          ? own.amount
          : await rates.convert(own.amount, own.currency, value.currency, tx);
      if (compare === null) {
        throw violation(period, own);
      }
      return [...done, { period, own, compare }];
    },
  });

  const ordered = LIMIT_ORDERING_PERIODS.flatMap(
    (period) => bounds.findLast((bound) => bound.period === period) ?? [],
  );
  const crossed = ordered
    .slice(1)
    .map((longer, index) => ({ shorter: ordered.at(index), longer }))
    .find(({ shorter, longer }) => shorter && moneyCompare(shorter.compare, longer.compare) > 0);
  if (crossed?.shorter) {
    const { shorter, longer } = crossed;
    const conflicting = shorter.period === changedPeriod ? longer : shorter;
    throw violation(conflicting.period, conflicting.own);
  }
}

function isOrderingPeriod(period: UserLimit['period']): period is OrderingPeriod {
  return (LIMIT_ORDERING_PERIODS as readonly string[]).includes(period);
}
