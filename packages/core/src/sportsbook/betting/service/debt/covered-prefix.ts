import { moneyCompare, moneySubtract } from '@openora/core/server';

export function coveredPrefix(amounts: readonly string[], total: string) {
  return amounts.reduce(
    (prefix, amount, index) =>
      prefix.count === index && moneyCompare(prefix.left, amount) >= 0
        ? { count: index + 1, left: moneySubtract(prefix.left, amount) }
        : prefix,
    { count: 0, left: total },
  );
}
