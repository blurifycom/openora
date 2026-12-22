import type { WagerTrackingCommands } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { recordRakebackSettledWager } from '../service/rakeback/record-rakeback-settled-wager.js';
import { recordRakebackWager } from '../service/rakeback/record-rakeback-wager.js';
import { reopenRakebackSettledWager } from '../service/rakeback/reopen-rakeback-settled-wager.js';
import { reverseRakebackSettledWager } from '../service/rakeback/reverse-rakeback-settled-wager.js';
import { reverseRakebackWager } from '../service/rakeback/reverse-rakeback-wager.js';
import type { RakebackDeps } from '../service/shared/deps.js';

export function rakebackWagerPort(deps: RakebackDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordRakebackWager(deps, tx, args),
    recordSettledWager: (tx: DrizzleTx, args) => recordRakebackSettledWager(deps, tx, args),
    reopenSettledWager: reopenRakebackSettledWager,
    reverseSettledWager: (tx: DrizzleTx, args) => reverseRakebackSettledWager(deps, tx, args),
    reverseWager: reverseRakebackWager,
  };
}
