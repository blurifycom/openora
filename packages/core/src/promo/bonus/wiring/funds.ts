import type { BonusFundLockCommands, BonusOutflowArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  lockPlayerFunds,
  readLockedFunds,
  type FundLockDeps,
} from '../service/funds/lock-player-funds.js';
import { releaseFundsOnOutflow } from '../service/funds/release-funds-on-outflow.js';

export function bonusFundLockPort(deps: FundLockDeps): BonusFundLockCommands {
  return {
    lockedFunds: lockPlayerFunds,
    readLockedFunds,
    onOutflow: (tx: DrizzleTx, args: BonusOutflowArgs) => releaseFundsOnOutflow(deps, tx, args),
  };
}
