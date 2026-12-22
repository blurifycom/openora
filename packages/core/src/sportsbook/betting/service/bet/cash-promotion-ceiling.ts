import type { SportsbookBetResult } from '@openora/core/contracts';
import { moneyMin, moneyMax } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';

export function cashPromotionCeiling(
  bet: Pick<SportsbookBetRow, 'promotionPotential' | 'maxLossRefund'>,
  result: SportsbookBetResult,
  payout: string,
): string {
  const boost = bet.promotionPotential ?? '0';
  switch (result) {
    case 'void':
      return '0';
    case 'lost':
      return moneyMin(bet.maxLossRefund, payout);
    case 'half_lost':
      return moneyMin(moneyMax(bet.maxLossRefund, boost), payout);
    default:
      return moneyMin(boost, payout);
  }
}
