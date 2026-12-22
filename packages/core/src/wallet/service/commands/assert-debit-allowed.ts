import {
  type WalletDebitArgs,
  WalletCorrectionTypeError,
  isPlayRefused,
  WalletCommandAmountError,
  RgLimitExceededError,
} from '@openora/core/contracts';
import { type DrizzleDb, isPositiveMoney } from '@openora/core/server';
import { WalletFeeRefRequiredError, WalletRgRestrictedError } from './commands.errors.js';
import type { WalletCommandsDeps } from './deps.js';

export async function assertDebitAllowed(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  { userId, amount, type, providerRef }: WalletDebitArgs,
): Promise<void> {
  if (type === 'win_reversal' || type === 'fee_refund') {
    throw new WalletCorrectionTypeError(type);
  }
  if (type === 'fee' && !providerRef?.providerRefId) {
    throw new WalletFeeRefRequiredError(type);
  }
  if (type === 'bet' && (await isPlayRefused(deps.playEligibility, userId, txn))) {
    throw new WalletRgRestrictedError();
  }

  if (type !== 'loss' && !isPositiveMoney(amount)) {
    throw new WalletCommandAmountError('debit', amount);
  }
}

export async function assertSpendAllowed(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    userId,
    amount,
    type,
    currency,
  }: Pick<WalletDebitArgs, 'userId' | 'amount' | 'type'> & { currency: string },
): Promise<void> {
  if (type === 'fee' && (await isPlayRefused(deps.playEligibility, userId, txn))) {
    throw new WalletRgRestrictedError();
  }

  if (type === 'bet' && deps.ports.rgLimits) {
    const decision = await deps.ports.rgLimits.checkWager(txn, userId, amount, currency);
    if (!decision.allowed) {
      throw new RgLimitExceededError('wager_limit_exceeded', decision);
    }
  }
}
