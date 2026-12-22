import { resolveExchangeRatePivot } from '@openora/core/contracts';
import { mapConcurrent, moneyCompare } from '@openora/core/server';
import type { WithdrawalRiskTag } from '../../contract/index.js';
import type { WalletTransaction } from '../../schema/index.js';
import {
  frequentWithdrawalWalletIds,
  LARGE_WITHDRAWAL_THRESHOLD,
} from '../auto-approval/frequent-withdrawal-wallet-ids.js';
import { getAutoWithdrawalConfigOrNull } from '../auto-approval/get-auto-withdrawal-config.js';
import type { WalletDeps } from '../shared/deps.js';
import { toPivotAmount } from '../shared/reference-snapshot.js';

export async function withdrawalRiskTags(
  deps: WalletDeps,
  withdrawals: readonly Pick<WalletTransaction, 'id' | 'walletId' | 'amount' | 'currency'>[],
): Promise<Map<WalletTransaction['id'], WithdrawalRiskTag[]>> {
  const frequentWalletIds = await frequentWithdrawalWalletIds(
    deps.drizzle.db,
    [...new Set(withdrawals.map((w) => w.walletId))],
    await getAutoWithdrawalConfigOrNull(deps),
  );
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig?.exchangeRate);
  const tags = await mapConcurrent(withdrawals, 5, async (w) => {
    const riskTags: WithdrawalRiskTag[] = [];
    const pivotAmount = await toPivotAmount(deps, w.amount, w.currency, pivotCurrency);
    if (pivotAmount === null || moneyCompare(pivotAmount, LARGE_WITHDRAWAL_THRESHOLD) >= 0) {
      riskTags.push('large_amount');
    }
    if (frequentWalletIds.has(w.walletId)) {
      riskTags.push('high_frequency');
    }
    return [w.id, riskTags] as const;
  });
  return new Map(tags);
}
