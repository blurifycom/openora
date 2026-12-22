import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RankPayoutDeps, PayoutSettings } from './rank.types.js';

async function readPayoutOrder(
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

export async function convertToPayoutCurrency(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  owed: { userId: Uuid; currency: string; amount: string },
  payout: PayoutSettings,
) {
  const targets = await readPayoutOrder(deps, tx, owed.userId, payout);
  if (targets.length === 0) {
    return owed;
  }
  for (const target of targets) {
    if (target === owed.currency) {
      return owed;
    }
    const amount = await deps.rates.convert(owed.amount, owed.currency, target, tx);
    if (amount !== null) {
      return { userId: owed.userId, currency: target, amount };
    }
    deps.logger.warn(
      { userId: owed.userId, from: owed.currency, to: target },
      'rank payout currency skipped - no rate',
    );
  }
  throw new Error(`no rate to pay a rank reward owed in ${owed.currency}`);
}
