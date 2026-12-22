import { isPositiveMoney } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { DECIMAL_ODDS, timesDecimal, EXACT_ONE, compareExact } from './times-decimal.js';

export function isUnusualPromotionPayout(
  bet: Pick<SportsbookBetRow, 'cashStake' | 'stake' | 'legs'>,
  payout: string,
): boolean {
  const odds = bet.legs.map((leg) => leg.odds);
  if (
    isPositiveMoney(bet.cashStake) ||
    odds.length === 0 ||
    !odds.every((o): o is string => o !== undefined && DECIMAL_ODDS.test(o))
  ) {
    return false;
  }
  const ceiling = odds.reduce(timesDecimal, timesDecimal(EXACT_ONE, bet.stake));
  return compareExact(timesDecimal(EXACT_ONE, payout), ceiling) > 0;
}
