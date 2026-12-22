import {
  type WalletCreditArgs,
  type WalletCreditOutcome,
  WalletCorrectionTypeError,
  WalletCommandAmountError,
  UuidSchema,
  WALLET_FEE_REFUND_UNMATCHED,
  WALLET_REVERSAL_UNMATCHED,
} from '@openora/core/contracts';
import { type DrizzleDb, isPositiveMoney } from '@openora/core/server';
import { resolveOrOpenWallet, selectWallet } from '../ledger-row/lock-wallets.js';
import { isTransferCredit } from '../ledger-row/write-transfer-credit-row.js';
import { balanceKey } from '../shared/balance-key.js';
import {
  WalletFeeRefRequiredError,
  WalletReferralRewardRefRequiredError,
  WalletBonusSourceRefRequiredError,
} from './commands.errors.js';
import type { WalletCommandsDeps } from './deps.js';

type CreditRefusal = Extract<WalletCreditOutcome, { ok: false }>;

function refuseCreditArgs({
  amount,
  type,
  providerRef,
  reversesTransactionId,
}: WalletCreditArgs): CreditRefusal | null {
  if (type === 'win_reversal' || type === 'fee') {
    throw new WalletCorrectionTypeError(type);
  }
  if (!isPositiveMoney(amount)) {
    throw new WalletCommandAmountError('credit', amount);
  }
  if (type === 'fee_refund' && !providerRef?.providerRefId) {
    throw new WalletFeeRefRequiredError(type);
  }
  if (
    type === 'fee_refund' &&
    (reversesTransactionId === undefined || !UuidSchema.safeParse(reversesTransactionId).success)
  ) {
    return { ok: false, reason: WALLET_FEE_REFUND_UNMATCHED };
  }
  if (type === 'referral_reward' && !providerRef?.providerRefId) {
    throw new WalletReferralRewardRefRequiredError();
  }
  return null;
}

function transferCreditOf(deps: WalletCommandsDeps, { type, providerRef }: WalletCreditArgs) {
  const transfer = isTransferCredit(type) ? type : null;
  const cashTransfer =
    transfer !== null && deps.ports.platformConfig?.wallet?.transferCredits === 'cash'
      ? transfer
      : null;
  const bonusSource = cashTransfer === null ? transfer : null;
  if (cashTransfer !== null && !providerRef?.providerRefId) {
    throw new WalletBonusSourceRefRequiredError(type);
  }
  return { cashTransfer, bonusSource };
}

function refuseReversal(
  deps: WalletCommandsDeps,
  { type, providerRef, reversesTransactionId }: WalletCreditArgs,
): CreditRefusal | null {
  if (
    type === 'bet_reversal' &&
    !providerRef?.externalRoundId &&
    (deps.ports.bonusWagering || !reversesTransactionId)
  ) {
    return { ok: false, reason: WALLET_REVERSAL_UNMATCHED };
  }
  if (reversesTransactionId !== undefined && !UuidSchema.safeParse(reversesTransactionId).success) {
    return { ok: false, reason: WALLET_REVERSAL_UNMATCHED };
  }
  return null;
}

export async function admitCredit(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  args: WalletCreditArgs,
) {
  const { userId, currency, allowNewCurrency, allowNewWallet } = args;
  const refused = refuseCreditArgs(args);
  if (refused) {
    return refused;
  }
  const { cashTransfer, bonusSource } = transferCreditOf(deps, args);
  const row = allowNewWallet
    ? await resolveOrOpenWallet(txn, userId, currency, bonusSource === null)
    : await selectWallet(txn, userId, bonusSource === null);
  if (!row) {
    return { ok: false as const, reason: 'wallet not found' };
  }
  if (!allowNewCurrency && balanceKey(row.currency) !== balanceKey(currency)) {
    return { ok: false as const, reason: 'currency mismatch' };
  }
  const unmatched = refuseReversal(deps, args);
  if (unmatched) {
    return unmatched;
  }
  return { ok: true as const, row, cashTransfer, bonusSource };
}
