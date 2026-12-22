import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RankPayoutDeps } from '../shared/deps.js';
import type { PayoutSettings } from './rank.types.js';

export async function readPayoutOrder(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  userId: Uuid,
  payout: PayoutSettings,
) {
  const player = payout.inPlayerCurrency
    ? (await deps.wallet.getBalances(userId, tx)).activeCurrency
    : null;
  return [player, payout.currency].flatMap((currency) =>
    currency === null || currency === undefined ? [] : [currency],
  );
}
