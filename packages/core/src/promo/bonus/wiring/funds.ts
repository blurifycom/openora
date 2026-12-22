import {
  createCell,
  type BonusFundLockCommands,
  type BonusOutflowArgs,
  type RealtimeTransport,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  lockPlayerFunds,
  readLockedFunds,
  type FundLockDeps,
} from '../service/funds/lock-player-funds.js';
import { releaseFundsOnOutflow } from '../service/funds/release-funds-on-outflow.js';
import { bonusBalanceChannel } from '../service/shared/bonus-balance-channel.js';
import type { BonusBalanceUpdate } from '../contract/index.js';
import type { BonusPluginContext } from './shared.js';

export function bonusFundLockPort(deps: FundLockDeps): BonusFundLockCommands {
  return {
    lockedFunds: lockPlayerFunds,
    readLockedFunds,
    onOutflow: (tx: DrizzleTx, args: BonusOutflowArgs) => releaseFundsOnOutflow(deps, tx, args),
  };
}

const BALANCE_SIGNALS = [
  ['promo.bonus.granted', 'granted'],
  ['promo.bonus.activated', 'activated'],
  ['promo.bonus.completed', 'completed'],
  ['promo.bonus.expired', 'expired'],
  ['promo.bonus.forfeited', 'forfeited'],
] as const;

export function wireBalanceSignals(ctx: BonusPluginContext) {
  const realtime = createCell<RealtimeTransport | null>(null);
  for (const [topic, reason] of BALANCE_SIGNALS) {
    ctx.events.on(topic, ({ userId, currency }, envelope) => {
      if (!envelope) {
        return;
      }
      return realtime.get()?.publish(bonusBalanceChannel(userId), {
        eventId: envelope.eventId,
        currency,
        reason,
      } satisfies BonusBalanceUpdate);
    });
  }
  return (bound: RealtimeTransport) => {
    realtime.set(bound);
  };
}
