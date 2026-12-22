import { moneyAdd, moneyCompare } from '@openora/core/server';
import { RacePositionsInvalidError } from './race.errors.js';

export function assertPositionsAffordable(
  prizePool: string,
  positions: readonly { prize: string }[],
) {
  const sum = positions.reduce((total, entry) => moneyAdd(total, entry.prize), '0');
  if (moneyCompare(sum, prizePool) > 0) {
    throw new RacePositionsInvalidError('the prizes sum to more than the prize pool');
  }
}
