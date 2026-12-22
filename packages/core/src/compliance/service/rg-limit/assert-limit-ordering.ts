import { and, eq, inArray } from 'drizzle-orm';
import type { User, LimitType, ExchangeRateReader } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { userLimit } from '../../schema/index.js';
import { LIMIT_ORDERING_PERIODS, type OrderingPeriod } from './limit-ordering-periods.js';
import { requireLimitCurrency } from './require-limit-currency.js';
import { LimitOrderingViolationError } from './rg-limit.errors.js';
import type { DrizzleTx } from '@openora/core/server';
import type { UserLimit } from '../../schema/index.js';

export async function assertLimitOrdering(
  tx: DrizzleTx,
  userId: User['id'],
  type: LimitType,
  changedPeriod: UserLimit['period'],
  changedValue: { amount: string; currency: string },
  rates: ExchangeRateReader,
): Promise<void> {
  if (type === 'session' || !isOrderingPeriod(changedPeriod)) {
    return;
  }
  const siblingRows = await tx
    .select()
    .from(userLimit)
    .where(
      and(
        eq(userLimit.userId, userId),
        eq(userLimit.type, type),
        inArray(userLimit.period, LIMIT_ORDERING_PERIODS),
      ),
    );

  const entries = new Map<
    OrderingPeriod,
    { compare: string; own: { amount: string; currency: string } }
  >();
  entries.set(changedPeriod, { compare: changedValue.amount, own: changedValue });

  for (const row of siblingRows) {
    const period = row.period;
    if (
      !isOrderingPeriod(period) ||
      period === changedPeriod ||
      row.amount === null ||
      row.currency === null
    ) {
      continue;
    }
    const resolved = requireLimitCurrency(row);
    const own = { amount: resolved.amount as string, currency: resolved.currency };
    const compare =
      resolved.currency === changedValue.currency
        ? own.amount
        : await rates.convert(own.amount, resolved.currency, changedValue.currency, tx);
    if (compare === null) {
      throw new LimitOrderingViolationError({
        type,
        period: changedPeriod,
        conflictingPeriod: period,
        bound: own,
      });
    }
    entries.set(period, { compare, own });
  }

  const ordered = LIMIT_ORDERING_PERIODS.filter((p) => entries.has(p));
  for (let i = 0; i < ordered.length - 1; i++) {
    const a = ordered.at(i);
    const b = ordered.at(i + 1);
    const va = a === undefined ? undefined : entries.get(a);
    const vb = b === undefined ? undefined : entries.get(b);
    if (a === undefined || b === undefined || va === undefined || vb === undefined) {
      continue;
    }
    if (moneyCompare(va.compare, vb.compare) > 0) {
      const conflictingPeriod = a === changedPeriod ? b : a;
      const bound = a === changedPeriod ? vb.own : va.own;
      throw new LimitOrderingViolationError({
        type,
        period: changedPeriod,
        conflictingPeriod,
        bound,
      });
    }
  }
}

function isOrderingPeriod(period: UserLimit['period']): period is OrderingPeriod {
  return (LIMIT_ORDERING_PERIODS as readonly string[]).includes(period);
}
