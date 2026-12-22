import type { DrizzleTx } from '@openora/core/server';
import type { RankPayoutDeps } from '../shared/deps.js';
import type { Granted } from './rank.types.js';

export async function announceGranted(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  granted: Granted | null,
) {
  if (granted) {
    await deps.events.emitInTransaction(tx, 'promo.bonus.granted', granted);
  }
  return granted;
}
