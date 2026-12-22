import type { User, SwapQuote } from '@openora/core/contracts';
import { balanceKey } from '../shared/balance-key.js';
import { type SwapDeps, rateLimitSwap } from './deps.js';
import { SwapPairUnsupportedError } from './swap.errors.js';

export async function quoteSwap(
  deps: SwapDeps,
  {
    userId,
    ...input
  }: {
    userId: User['id'];
    fromCurrency: string;
    toCurrency: string;
    fromAmount: string;
  },
): Promise<SwapQuote> {
  await rateLimitSwap(deps, userId);
  assertPair(deps, input.fromCurrency, input.toCurrency);
  const quote = await deps.adapter.getQuote({ ...input, userId });
  if (!quote) {
    throw new SwapPairUnsupportedError(input.fromCurrency, input.toCurrency);
  }
  return quote;
}

export function assertPair(deps: SwapDeps, fromCurrency: string, toCurrency: string): void {
  if (balanceKey(fromCurrency) === balanceKey(toCurrency)) {
    throw new SwapPairUnsupportedError(fromCurrency, toCurrency);
  }
  if (deps.adapter.supportsPair && !deps.adapter.supportsPair(fromCurrency, toCurrency)) {
    throw new SwapPairUnsupportedError(fromCurrency, toCurrency);
  }
}
