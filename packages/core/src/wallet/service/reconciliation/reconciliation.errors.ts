import type { WalletReconciliationFindingKind } from '@openora/core/contracts';
import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';
import type { ReconciliationResolution } from '../../contract/index.js';

export const ReconciliationFindingNotFoundError = makeNotFoundError('ReconciliationFinding');

export const ReconciliationCreditTransactionNotFoundError = makeNotFoundError(
  'ReconciliationCreditTransaction',
);

export const ReconciliationCreditMismatchError = makeConflictError(
  'ReconciliationCreditMismatchError',
  "The referenced transaction is not a manual credit matching this finding's currency and amount",
);

export const DepositAlreadyRefundedError = makeConflictError(
  'DepositAlreadyRefundedError',
  'This deposit was already refunded on chain and cannot be refunded or credited again',
);

export const ReconciliationRefundAmountError = createDomainError<
  [refunded: string, deposited: string | null]
>(
  'ReconciliationRefundAmountError',
  (refunded, deposited) =>
    `A refund of ${refunded} does not match the ${deposited ?? 'unknown'} this finding is about`,
);

export const ReconciliationAttributionError = createDomainError<[reason: string]>(
  'ReconciliationAttributionError',
  (reason) => `The deposit cannot be credited to this player: ${reason}`,
);

export type ReconciliationRefusalReason =
  | 'outcome_not_allowed_for_kind'
  | 'deposit_credit_names_a_transaction'
  | 'credit_names_no_transaction'
  | 'withdrawal_not_processing'
  | 'swap_not_processing'
  | 'refund_destination_without_note'
  | 'refund_without_vendor_id'
  | 'ledger_deposit_not_completed'
  | 'ledger_deposit_not_failed'
  | 'not_a_ledger_pair'
  | 'unpriced_rows_after_cut'
  | 'credit_not_completed'
  | 'credit_already_used'
  | 'baseline_moved'
  | 'drift_changed'
  | 'pair_not_clean';

export class ReconciliationOutcomeNotAllowedError extends Error {
  readonly data: { reason: ReconciliationRefusalReason };

  constructor(
    kind: WalletReconciliationFindingKind,
    outcome: ReconciliationResolution['outcome'],
    reason: ReconciliationRefusalReason = 'outcome_not_allowed_for_kind',
  ) {
    super(`A ${kind} finding cannot be resolved as ${outcome}: ${reason}`);
    this.name = 'ReconciliationOutcomeNotAllowedError';
    this.data = { reason };
  }
}
