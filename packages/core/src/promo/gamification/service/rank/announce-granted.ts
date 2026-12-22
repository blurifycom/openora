import type { DrizzleTx } from '@openora/core/server';
import type { RankPayoutDeps } from './rank.types.js';
import type { BonusGranted } from '../shared/shared.types.js';

export async function announceGranted(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  granted: BonusGranted | null,
) {
  if (granted) {
    await deps.events.emitInTransaction(tx, 'promo.bonus.granted', granted);
  }
  return granted;
}
