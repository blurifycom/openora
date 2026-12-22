import type { WagerReversalArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { reverseRaceWager } from './reverse-race-wager.js';

export async function reverseRaceSettledWager(
  tx: DrizzleTx,
  args: WagerReversalArgs,
): Promise<void> {
  await reverseRaceWager(tx, args);
}
