import type {
  BonusCloseRoundArgs,
  BonusSettleArgs,
  BonusWagerArgs,
  BonusWageringCommands,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { closeBonusRound, settleBonusRound } from '../service/wagering/settle-bonus-round.js';
import { wagerStake } from '../service/wagering/wager-stake.js';
import type { WageringDeps } from '../service/shared/deps.js';

export function bonusWageringPort(deps: WageringDeps): BonusWageringCommands {
  return {
    wager: (tx: DrizzleTx, args: BonusWagerArgs) => wagerStake(deps, tx, args),
    settle: (tx: DrizzleTx, args: BonusSettleArgs) => settleBonusRound(deps, tx, args),
    closeRound: (tx: DrizzleTx, args: BonusCloseRoundArgs) => closeBonusRound(deps, tx, args),
  };
}
