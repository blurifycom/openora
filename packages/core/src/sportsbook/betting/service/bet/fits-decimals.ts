import { moneyEquals, moneyFloorToScale } from '@openora/core/server';

export function fitsDecimals(amount: string, decimals: number): boolean {
  return moneyEquals(moneyFloorToScale(amount, decimals), amount);
}
