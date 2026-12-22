import { type DrizzleTx, isPositiveMoney } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { LedgerDeps, SettleArgs } from './bet.types.js';
import { settledReversal } from './settled-reversal.js';

export async function reverseSettledStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
  args: SettleArgs,
): Promise<void> {
  if (!deps.wagerTracking?.reverseSettledWager || !isPositiveMoney(bet.cashStake)) {
    return;
  }
  await deps.wagerTracking.reverseSettledWager(tx, settledReversal(bet, args));
}
