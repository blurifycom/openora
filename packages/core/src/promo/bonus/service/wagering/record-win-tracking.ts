import type { BonusSettleArgs, BonusCloseRoundArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { WageringDeps } from '../shared/deps.js';
import { isPositive } from './split-across-grants.js';

export async function reverseWagerTracking(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusSettleArgs,
  realAmount: string,
) {
  if (!isPositive(realAmount)) {
    return;
  }
  await deps.wagerTracking?.reverseWager?.(tx, {
    userId: args.userId,
    currency: args.currency,
    round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
    realAmount,
  });
}

export async function closeWagerTracking(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusCloseRoundArgs,
) {
  await deps.wagerTracking?.closeRound?.(tx, {
    userId: args.userId,
    currency: args.currency,
    round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
  });
}

export async function recordWinTracking(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusSettleArgs,
  realAmount: string,
) {
  if (!isPositive(realAmount)) {
    return;
  }
  await deps.wagerTracking?.recordWin?.(tx, {
    userId: args.userId,
    currency: args.currency,
    round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
    realAmount,
  });
}
