import { moneyCompare, moneySubtract } from '@openora/core/server';

export function unconsumed<T extends { amount: string }>(
  shortfalls: readonly T[],
  consumed: string,
): (T & { remaining: string })[] {
  let left = consumed;
  const rest: (T & { remaining: string })[] = [];
  for (const shortfall of shortfalls) {
    if (moneyCompare(left, shortfall.amount) >= 0) {
      left = moneySubtract(left, shortfall.amount);
      continue;
    }
    rest.push({ ...shortfall, remaining: moneySubtract(shortfall.amount, left) });
    left = '0';
  }
  return rest;
}
