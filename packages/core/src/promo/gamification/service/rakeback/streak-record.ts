import { moneyCompare, MONEY_ZERO } from '@openora/core/server';
import type { StreakRakebackMode } from '../../contract/index.js';
import type { RakebackRate } from './rakeback.types.js';

export function streakRecord(
  rate: RakebackRate,
):
  | { streakMode: StreakRakebackMode; streakPercent: string }
  | { streakMode: null; streakPercent: null } {
  const percent = rate.mode === 'unranked' ? rate.ratePercent : rate.upliftPercent;
  return moneyCompare(percent, MONEY_ZERO) > 0
    ? { streakMode: rate.mode, streakPercent: percent }
    : { streakMode: null, streakPercent: null };
}
