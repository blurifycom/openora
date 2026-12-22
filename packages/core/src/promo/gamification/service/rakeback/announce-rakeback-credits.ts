import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { announceCashCredits } from '../shared/announce-cash-credits.js';
import type { RakebackClaimDeps } from '../shared/deps.js';
import type { RakebackPaid } from './rakeback.types.js';

export async function announceRakebackCredits(
  deps: RakebackClaimDeps,
  tx: DrizzleTx,
  userId: Uuid,
  paid: readonly RakebackPaid[],
) {
  const events = deps.events;
  if (!events) {
    return;
  }
  await announceCashCredits(tx, { events, identity: deps.identity }, userId, paid);
}
