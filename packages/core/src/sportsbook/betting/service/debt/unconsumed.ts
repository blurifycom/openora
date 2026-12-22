import { moneyCompare, moneySubtract } from '@openora/core/server';
import { coveredPrefix } from './covered-prefix.js';

export function unconsumed<T extends { amount: string }>(
  shortfalls: readonly T[],
  consumed: string,
): (T & { remaining: string })[] {
  const { count, left } = coveredPrefix(
    shortfalls.map((shortfall) => shortfall.amount),
    consumed,
  );
  return shortfalls
    .slice(count)
    .filter((shortfall, i) => i === 0 || moneyCompare(shortfall.amount, '0') > 0)
    .map((shortfall, i) => ({
      ...shortfall,
      remaining: moneySubtract(shortfall.amount, i === 0 ? left : '0'),
    }));
}
