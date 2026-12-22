import { eq } from 'drizzle-orm';
import { moneyCompare, sumInPivot, type DrizzleService } from '@openora/core/server';
import type {
  ExchangeRateReader,
  KycWithdrawalPolicy,
  WalletReader,
} from '@openora/core/contracts';
import {
  globalKycConfig,
  GLOBAL_KYC_CUMULATIVE_DEPOSIT_THRESHOLD_DEFAULT,
  GLOBAL_KYC_ENABLED_DEFAULT,
} from '../schema/index.js';

export type KycWithdrawalGateDeps = {
  drizzle: DrizzleService;
  rates: ExchangeRateReader | undefined;
  walletReader: WalletReader;
};

export const createKycWithdrawalGate = ({
  drizzle,
  rates,
  walletReader,
}: KycWithdrawalGateDeps): KycWithdrawalPolicy => ({
  async requiresKycForWithdrawal({ userId, pivotAmount, pivotCurrency }) {
    const [config] = await drizzle.db
      .select()
      .from(globalKycConfig)
      .where(eq(globalKycConfig.singletonKey, 'global'));
    if (!(config?.enabled ?? GLOBAL_KYC_ENABLED_DEFAULT)) {
      return false;
    }
    if (pivotAmount === null) {
      return true;
    }
    const withdrawalThreshold = config?.withdrawalThreshold ?? null;
    if (withdrawalThreshold !== null && moneyCompare(pivotAmount, withdrawalThreshold) > 0) {
      return true;
    }
    const cumulativeDeposits = await sumInPivot(
      await walletReader.getDepositsByCurrency(userId),
      pivotCurrency,
      rates,
    );
    return (
      cumulativeDeposits === null ||
      moneyCompare(
        cumulativeDeposits,
        config?.cumulativeDepositThreshold ?? GLOBAL_KYC_CUMULATIVE_DEPOSIT_THRESHOLD_DEFAULT,
      ) > 0
    );
  },
});
