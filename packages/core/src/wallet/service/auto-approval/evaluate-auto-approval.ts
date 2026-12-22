import { eq } from 'drizzle-orm';
import {
  type User,
  type WalletRail,
  resolveExchangeRatePivot,
  WITHDRAWAL_LOCK_TAG,
  type TagKey,
} from '@openora/core/contracts';
import { moneyCompare, MONEY_ZERO } from '@openora/core/server';
import type { WalletAutoWithdrawalConfig } from '../../contract/index.js';
import { type WalletTransaction, type Wallet, autoWithdrawalRule } from '../../schema/index.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { toPivotAmount } from '../shared/reference-snapshot.js';
import { destinationIsUnmatured } from '../withdrawal/assert-destination-address-matured.js';
import {
  withdrawalNeedsKyc,
  autoApprovalKycStatus,
  isKycPassed,
} from '../withdrawal/kyc-blocks-withdrawal.js';
import type { AutoApprovalGates } from './auto-approval.types.js';
import {
  frequentWithdrawalWalletIds,
  LARGE_WITHDRAWAL_THRESHOLD,
} from './frequent-withdrawal-wallet-ids.js';
import { getAutoWithdrawalConfig } from './get-auto-withdrawal-config.js';

export async function evaluateAutoApproval(
  deps: WalletDeps,
  {
    userId,
    amount,
    currency,
    transactionId,
    walletId,
    rail,
    reviewRequired,
  }: {
    userId: User['id'];
    amount: string;
    currency: string;
    transactionId: WalletTransaction['id'];
    walletId: Wallet['id'];
    rail: WalletRail;
    reviewRequired: boolean | undefined;
  },
): Promise<AutoApprovalGates | null> {
  const skip = (gate: string): null => {
    walletLogger.info({ userId, walletId, gate }, 'auto-withdrawal skipped');
    return null;
  };
  const cfg = deps.platformConfig?.autoWithdrawal;
  if (!cfg?.enabled) {
    return skip('disabled');
  }
  const threshold = await resolveAutoThreshold(deps, userId, rail);
  if (!threshold || moneyCompare(threshold.value, MONEY_ZERO) <= 0) {
    return skip('no_threshold');
  }
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig?.exchangeRate);
  const pivotAmount = await toPivotAmount(deps, { amount, currency, pivotCurrency });
  if (pivotAmount === null || moneyCompare(pivotAmount, threshold.value) > 0) {
    return skip('over_threshold');
  }

  const kycRequired = await withdrawalNeedsKyc(deps, userId, pivotAmount, pivotCurrency);
  const kycStatus = await autoApprovalKycStatus(deps, userId);
  if (kycRequired && !isKycPassed(kycStatus)) {
    return skip('kyc');
  }

  const effectiveExcludeTags = threshold.config.excludeRiskFlags;
  if (reviewRequired !== false && effectiveExcludeTags.includes('withdrawal_review')) {
    return skip('review_required');
  }

  const riskTags = await autoApprovalRiskTags(deps, userId);
  if (riskTags.includes(WITHDRAWAL_LOCK_TAG)) {
    return skip('withdrawal_lock');
  }
  if (await destinationIsUnmatured(deps, transactionId, userId, currency)) {
    return skip('new_address');
  }
  if (riskTags.some((t) => effectiveExcludeTags.includes(t))) {
    return skip('risk_tag');
  }

  const heuristics = await autoApprovalHeuristics(deps, {
    walletId,
    amount: pivotAmount,
    config: threshold.config,
  });
  if (heuristics.largeAmount || heuristics.highFrequency) {
    return skip('heuristics');
  }

  return {
    threshold: threshold.value,
    thresholdSource: threshold.source,
    kycRequired,
    kycStatus,
    riskTagsEvaluated: riskTags,
    effectiveExcludeTags,
    pivotAmount,
    pivotCurrency,
  };
}

async function resolveAutoThreshold(
  deps: WalletDeps,
  userId: User['id'],
  rail: WalletRail,
): Promise<{
  value: string;
  source: 'per-player' | 'global';
  config: WalletAutoWithdrawalConfig;
} | null> {
  const config = await getAutoWithdrawalConfig(deps);
  const [rule] = await deps.drizzle.db
    .select()
    .from(autoWithdrawalRule)
    .where(eq(autoWithdrawalRule.userId, userId));
  if (rule) {
    return { value: rule.threshold, source: 'per-player', config };
  }
  const global = rail === 'crypto' ? config.cryptoThreshold : config.fiatThreshold;
  return { value: global, source: 'global', config };
}

async function autoApprovalRiskTags(deps: WalletDeps, userId: User['id']): Promise<TagKey[]> {
  const byUser = await deps.riskTags.getActiveTagKeys([userId]);
  return byUser.get(userId) ?? [];
}

async function autoApprovalHeuristics(
  deps: WalletDeps,
  {
    walletId,
    amount,
    config,
  }: {
    walletId: Wallet['id'];
    amount: string;
    config: WalletAutoWithdrawalConfig;
  },
): Promise<{ largeAmount: boolean; highFrequency: boolean }> {
  const frequent = await frequentWithdrawalWalletIds(deps.drizzle.db, [walletId], config);
  return {
    largeAmount: moneyCompare(amount, LARGE_WITHDRAWAL_THRESHOLD) >= 0,
    highFrequency: frequent.has(walletId),
  };
}
