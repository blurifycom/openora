import type { OnRampQuote } from '@openora/core/contracts';
import { admitOnRamp } from './admit-on-ramp.js';
import { assertPurchasable } from './assert-purchasable.js';
import type { OnRampDeps, OnRampPurchase } from './deps.js';
import { fetchQuotes } from './fetch-quotes.js';

export async function quoteOnRamp(
  deps: OnRampDeps,
  purchase: OnRampPurchase,
): Promise<OnRampQuote[]> {
  const country = await admitOnRamp(deps, purchase.userId, purchase.meta);
  await assertPurchasable(deps, purchase, country);
  return fetchQuotes(deps, purchase, country);
}
