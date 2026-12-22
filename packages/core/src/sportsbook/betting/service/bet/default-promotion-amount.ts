import type { SportsbookBetResult } from '@openora/core/contracts';
import { isPositiveMoney } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { cashPromotionCeiling } from './cash-promotion-ceiling.js';

export function defaultPromotionAmount(
  bet: Pick<SportsbookBetRow, 'cashStake' | 'promotionPotential' | 'maxLossRefund'>,
  result: SportsbookBetResult,
  payout: string,
): string {
  if (!isPositiveMoney(bet.cashStake) || result === 'lost') {
    return payout;
  }
  return result === 'half_lost' ? '0' : cashPromotionCeiling(bet, result, payout);
}
