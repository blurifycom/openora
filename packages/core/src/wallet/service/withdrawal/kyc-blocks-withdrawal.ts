import {
  type KycStatus,
  normalizeKycStatus,
  type User,
  type ClientMeta,
  resolveExchangeRatePivot,
} from '@openora/core/contracts';
import type { WalletTransaction } from '../../schema/index.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { toPivotAmount } from '../shared/reference-snapshot.js';
import { KycRequiredError } from './withdrawal.errors.js';

const KYC_PASS_STATUSES: ReadonlySet<KycStatus> = new Set(['approved', 'manually_overridden']);

export const isKycPassed = (status: KycStatus | null) =>
  status !== null && KYC_PASS_STATUSES.has(normalizeKycStatus(status));

export async function assertKycForWithdrawal(
  deps: WalletDeps,
  userId: User['id'],
  { amount, currency }: Pick<WalletTransaction, 'amount' | 'currency'>,
  meta: ClientMeta,
) {
  if (!(await kycBlocksWithdrawal(deps, userId, amount, currency))) {
    return;
  }

  try {
    const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
    await deps.audit.record({
      actorType: 'player',
      actorId: userId,
      action: 'wallet.withdrawal.kyc_required',
      resourceType: playerId ? 'player' : 'user',
      resourceId: playerId ?? userId,
      result: 'failure',
      after: { amount, currency },
      ...meta,
    });
  } catch (err) {
    walletLogger.error({ err, userId }, 'KYC withdrawal refusal audit write failed');
  }
  throw new KycRequiredError();
}

export async function kycBlocksWithdrawal(
  deps: WalletDeps,
  userId: User['id'],
  amount: string,
  currency: string,
): Promise<boolean> {
  if (!deps.platformConfig?.kyc?.gateWithdrawals) {
    return false;
  }
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig.exchangeRate);
  const pivotAmount = await toPivotAmount(deps, { amount, currency, pivotCurrency });
  if (!(await withdrawalNeedsKyc(deps, userId, pivotAmount, pivotCurrency))) {
    return false;
  }
  return !isKycPassed(await autoApprovalKycStatus(deps, userId));
}

export function withdrawalNeedsKyc(
  deps: WalletDeps,
  userId: User['id'],
  pivotAmount: string | null,
  pivotCurrency: string,
): Promise<boolean> {
  return deps.kycPolicy.requiresKycForWithdrawal({ userId, pivotAmount, pivotCurrency });
}

export async function autoApprovalKycStatus(
  deps: WalletDeps,
  userId: User['id'],
): Promise<KycStatus | null> {
  if (!deps.directory) {
    return null;
  }
  const [summary] = await deps.directory.lookupPlayers([userId]);
  return summary?.kycStatus ?? null;
}
