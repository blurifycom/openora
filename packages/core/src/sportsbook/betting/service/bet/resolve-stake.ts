import type { SportsbookPromotion } from '@openora/core/contracts';
import type { SportsbookBetRow } from '../../schema/index.js';

type ResolvedStake = Pick<SportsbookBetRow, 'cashStake' | 'voidPayout' | 'maxLossRefund'>;

export function resolveStake(
  stake: string,
  promotion: SportsbookPromotion | undefined,
): ResolvedStake {
  if (promotion?.stake === 'promotion') {
    return {
      cashStake: '0',
      voidPayout: promotion.voidReturnsStake ? stake : '0',
      maxLossRefund: '0',
    };
  }
  return {
    cashStake: stake,
    voidPayout: stake,
    maxLossRefund: promotion?.refundsLoss ? stake : '0',
  };
}
