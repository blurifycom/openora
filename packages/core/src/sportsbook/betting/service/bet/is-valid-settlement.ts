import type { SportsbookBetResult } from '@openora/core/contracts';
import { moneyEquals, isPositiveMoney, moneyCompare } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { fitsDecimals } from './fits-decimals.js';

export function isValidSettlement(
  bet: Pick<SportsbookBetRow, 'cashStake' | 'voidPayout' | 'maxLossRefund' | 'currencyDecimals'>,
  result: SportsbookBetResult,
  payout: string,
): boolean {
  return (
    fitsDecimals(payout, bet.currencyDecimals) &&
    (result !== 'void' ||
      moneyEquals(payout, bet.voidPayout) ||
      (!isPositiveMoney(bet.cashStake) && !isPositiveMoney(payout))) &&
    (result !== 'lost' || moneyCompare(payout, bet.maxLossRefund) <= 0)
  );
}
