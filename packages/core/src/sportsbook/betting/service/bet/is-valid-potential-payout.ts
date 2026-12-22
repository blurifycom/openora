import { moneyCompare } from '@openora/core/server';
import { fitsDecimals } from './fits-decimals.js';

export function isValidPotentialPayout(
  payout: string,
  cashStake: string,
  decimals: number,
): boolean {
  return fitsDecimals(payout, decimals) && moneyCompare(payout, cashStake) >= 0;
}

export function isValidPromotionPotential(
  amount: string,
  payout: string,
  decimals: number,
): boolean {
  return fitsDecimals(amount, decimals) && moneyCompare(amount, payout) <= 0;
}
