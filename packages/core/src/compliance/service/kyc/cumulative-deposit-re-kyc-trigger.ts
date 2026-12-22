import * as z from 'zod';
import { PlayerSchema, MoneyAmountSchema } from '@openora/core/contracts';
import { moneyCompare, moneyFloorToScale, moneyDivide } from '@openora/core/server';

const ReKycSnapshotSchema = PlayerSchema.pick({
  currency: true,
  totalDeposits: true,
}).extend({ lastTriggeredDeposits: MoneyAmountSchema });

export type ReKycPlayerSnapshot = z.infer<typeof ReKycSnapshotSchema>;

export type ReKycTrigger = {
  requiresReverify(
    player: ReKycPlayerSnapshot,
    thresholds: Record<string, string> | undefined,
  ): boolean;
};

const depositBand = (amount: string, threshold: string) =>
  moneyFloorToScale(moneyDivide(amount, threshold), 0);

export const cumulativeDepositReKycTrigger: ReKycTrigger = {
  requiresReverify(player, thresholds) {
    const threshold = thresholds?.[player.currency];
    if (threshold === undefined || moneyCompare(threshold, '0') <= 0) {
      return false;
    }
    return (
      moneyCompare(
        depositBand(player.totalDeposits, threshold),
        depositBand(player.lastTriggeredDeposits, threshold),
      ) > 0
    );
  },
};
