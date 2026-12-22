import {
  WalletReplayMismatchError,
  type WalletProviderRef,
  type WalletTransactionType,
} from '@openora/core/contracts';
import { moneyEquals } from '@openora/core/server';
import type { ManualAdjustmentDirection } from '../../contract/index.js';
import type { Wallet, WalletTransaction } from '../../schema/index.js';
import { balanceKey } from '../shared/balance-key.js';

export type LedgerRequest = {
  walletId: Wallet['id'];
  type: WalletTransactionType;
  direction: ManualAdjustmentDirection;
  amount: string;
  currency: string | undefined;
  externalRoundId: string | undefined;
  reversesTransactionId?: string;
};

export function assertReplayMatches(
  stored: WalletTransaction,
  request: LedgerRequest,
  providerRef: WalletProviderRef,
): void {
  const matches =
    stored.correctionRequestedAmount === null &&
    stored.walletId === request.walletId &&
    stored.type === request.type &&
    (stored.direction ?? request.direction) === request.direction &&
    (request.currency === undefined || balanceKey(stored.currency) === request.currency) &&
    (stored.externalRoundId === null || stored.externalRoundId === request.externalRoundId) &&
    (request.reversesTransactionId === undefined ||
      stored.reversedTransactionId === request.reversesTransactionId) &&
    moneyEquals(stored.amount, request.amount);
  if (!matches) {
    throw new WalletReplayMismatchError(
      providerRef.providerName,
      providerRef.providerRefId,
      stored.id,
    );
  }
}
