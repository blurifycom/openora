import { createLogger, isPositiveMoney } from '@openora/core/server';
import { readConfig } from '../config/read-config.js';
import type { LedgerDeps, ReserveArgs } from './bet.types.js';

const logger = createLogger('sportsbook');

export async function readPromotionUsdRate(
  deps: LedgerDeps,
  args: ReserveArgs,
): Promise<string | null> {
  if (args.promotion?.stake !== 'promotion') {
    return null;
  }
  const { promotions } = await readConfig(deps.config);
  if (promotions.maxPromotionStakeUsd === null) {
    return null;
  }
  const quote = deps.rates ? await deps.rates.getRate(args.currency, 'USD') : null;
  if (!quote || !isPositiveMoney(quote.rate)) {
    logger.warn(
      { currency: args.currency, providerBetId: args.providerBetId },
      'sportsbook: no USD rate for a promotion-paid stake, refusing it under the cap',
    );
    return null;
  }
  return quote.rate;
}
