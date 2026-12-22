import type { SportsbookBetResult } from '@openora/core/contracts';
import { isPositiveMoney, moneyCompare, moneyEquals } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { cashPromotionCeiling } from './cash-promotion-ceiling.js';
import { fitsDecimals } from './fits-decimals.js';

export function isValidPromotionAmount(
  bet: Pick<
    SportsbookBetRow,
    'cashStake' | 'promotionType' | 'promotionPotential' | 'maxLossRefund' | 'currencyDecimals'
  >,
  result: SportsbookBetResult,
  payout: string,
  promotionAmount: string,
): boolean {
  return (
    fitsDecimals(promotionAmount, bet.currencyDecimals) &&
    (bet.promotionType !== null || !isPositiveMoney(promotionAmount)) &&
    (isPositiveMoney(bet.cashStake)
      ? moneyCompare(promotionAmount, cashPromotionCeiling(bet, result, payout)) <= 0
      : moneyEquals(promotionAmount, payout))
  );
}
