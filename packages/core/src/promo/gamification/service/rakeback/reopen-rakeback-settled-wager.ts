import type { WagerReversalArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { reverseRakebackWager } from './reverse-rakeback-wager.js';

export async function reopenRakebackSettledWager(
  tx: DrizzleTx,
  args: WagerReversalArgs,
): Promise<void> {
  await reverseRakebackWager(tx, args);
}
