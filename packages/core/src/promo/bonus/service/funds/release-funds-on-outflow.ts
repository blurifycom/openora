import { type BonusOutflowArgs, BonusFundsLockedError } from '@openora/core/contracts';
import { type DrizzleTx, moneyAdd, moneyCompare } from '@openora/core/server';
import { forfeitHeldGrants } from '../grant/forfeit-held-grants.js';
import { type FundLockDeps, lockPlayerFunds } from './lock-player-funds.js';

export async function releaseFundsOnOutflow(
  deps: FundLockDeps,
  tx: DrizzleTx,
  args: BonusOutflowArgs,
): Promise<void> {
  if (args.outflow === 'withdrawal' && deps.settings.withdrawalWhileActive === 'forfeit') {
    await forfeitHeldGrants(deps.lifecycle, tx, {
      userId: args.userId,
      reason: 'withdrawal_while_active',
      actor: args.actor,
      note: args.note,
      ...(args.meta === undefined ? {} : { meta: args.meta }),
      acknowledgedGrantIds: args.acknowledgedGrantIds,
    });
    return;
  }
  const { locked, free } = await lockPlayerFunds(tx, {
    userId: args.userId,
    currency: args.currency,
    realBalance: moneyAdd(args.balanceAfter, args.amount),
  });
  if (moneyCompare(args.balanceAfter, locked) < 0) {
    throw new BonusFundsLockedError(deps.settings.lockedFundsMessage, {
      outflow: args.outflow,
      currency: args.currency,
      locked,
      free,
    });
  }
}
