import { type DrizzleTx, isPositiveMoney } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { LedgerDeps, ReopenArgs } from './bet.types.js';
import { settledReversal } from './settled-reversal.js';

export async function reopenSettledStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
  args: ReopenArgs,
): Promise<void> {
  if (
    !deps.wagerTracking?.reopenSettledWager ||
    bet.result === 'void' ||
    !isPositiveMoney(bet.cashStake)
  ) {
    return;
  }
  await deps.wagerTracking.reopenSettledWager(tx, settledReversal(bet, args));
}
