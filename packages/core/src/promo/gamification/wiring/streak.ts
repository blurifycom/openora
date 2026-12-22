import type { WagerTrackingCommands } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { recordStreakWager } from '../service/streak/record-streak-wager.js';
import { reverseStreakWager } from '../service/streak/reverse-streak-wager.js';
import type { StreakServiceDeps } from '../service/shared/deps.js';

export function streakWagerPort(deps: StreakServiceDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordStreakWager(deps, tx, args),
    reverseWager: reverseStreakWager,
  };
}
