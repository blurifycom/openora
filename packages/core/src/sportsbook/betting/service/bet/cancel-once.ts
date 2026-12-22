import type { LedgerDeps, CancelArgs, StepHook, LedgerResult } from './bet.types.js';
import { cancelKnown } from './cancel-known.js';
import { cancelUnknown } from './cancel-unknown.js';
import { findBet } from './find-bet.js';

export async function cancelOnce(
  deps: LedgerDeps,
  args: CancelArgs,
  step?: StepHook,
): Promise<LedgerResult> {
  const bet = await findBet(deps.drizzle.db, args);
  if (bet) {
    return cancelKnown(deps, args, bet, step);
  }
  const tombstoned = await cancelUnknown(deps, args);
  if (tombstoned !== 'bet_appeared') {
    return tombstoned;
  }
  const appeared = await findBet(deps.drizzle.db, args);
  if (!appeared) {
    throw new Error('sportsbook cancel: a bet seen under its lock is gone');
  }
  return cancelKnown(deps, args, appeared, step);
}
