import { moneyCompare, moneySubtract } from '@openora/core/server';
import type { RaceLeaderboardEntry } from '../../contract/index.js';

export function amountToNextPaidPosition(
  paidPositions: number,
  entries: readonly RaceLeaderboardEntry[],
  ownIndex: number,
): string | null {
  if (paidPositions === 0 || ownIndex < paidPositions) {
    return null;
  }
  const lastPaid = entries[paidPositions - 1];
  const ownEntry = entries[ownIndex];
  if (!lastPaid || !ownEntry) {
    return null;
  }
  return moneyCompare(lastPaid.wagered, ownEntry.wagered) <= 0
    ? '0'
    : moneySubtract(lastPaid.wagered, ownEntry.wagered);
}
