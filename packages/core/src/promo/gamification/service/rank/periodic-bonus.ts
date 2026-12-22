import { moneyCompare, moneyDivide, moneyScaleBy, moneyAdd, moneyMin } from '@openora/core/server';
import type { PeriodEarnings } from './rank.types.js';

const percentOf = (base: string, percent: string | null) =>
  percent === null || moneyCompare(base, '0') <= 0
    ? '0'
    : moneyDivide(moneyScaleBy(base, percent), '100');

export function periodicBonus(earnings: PeriodEarnings): string | null {
  const earned = moneyAdd(
    percentOf(earnings.margin, earnings.edgePercent),
    percentOf(earnings.netLoss, earnings.netLossPercent),
  );
  if (moneyCompare(earned, '0') <= 0) {
    return null;
  }
  return earnings.cap === null ? earned : moneyMin(earned, earnings.cap);
}
