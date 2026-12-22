import { walletBalanceContract } from './balance.js';
import { withdrawalContract } from './withdrawal/withdrawal.js';
import { depositContract } from './deposit.js';
import { adjustmentContract } from './adjustment.js';
import { historyContract } from './history.js';
import { withdrawalQueueContract } from './withdrawal/withdrawal-queue.js';
import { autoApprovalContract } from './auto-approval.js';
import { turnoverContract } from './turnover.js';
import { assetContract } from './asset.js';
import { addressBookContract } from './address-book/address-book.js';
import { swapContract } from './swap.js';
import { onRampContract } from './on-ramp.js';
import { custodySweepContract } from './custody-sweep.js';
import { reconciliationContract } from './reconciliation.js';

export {
  OnRampOptionsSchema,
  OnRampQuoteSchema,
  WalletRailSchema,
  WalletTransactionStatusSchema,
  WalletTransactionTypeSchema,
  WalletReconciliationFindingKindSchema,
  WalletReconciliationFindingStatusSchema,
} from '@openora/core/contracts';
export * from './agent-tools.js';
export {
  MANUAL_ADJUSTMENT_DIRECTIONS,
  ManualAdjustmentDirectionSchema,
  type ManualAdjustmentDirection,
  WalletTransactionSchema,
  WalletReferenceConversionSchema,
  type WalletReferenceConversion,
  AdminWalletTransactionSchema,
  type AdminWalletTransaction,
  DestinationTagInputSchema,
  TransactionResultSchema,
  type TransactionResult,
  PaymentWebhookInputSchema,
  PaymentWebhookOutputSchema,
  PaymentWebhookProviderInputSchema,
  JobRunResultSchema,
} from './shared.js';
export * from './address-book/address-validation.js';
export * from './balance.js';
export * from './withdrawal/withdrawal.js';
export * from './deposit.js';
export * from './adjustment.js';
export * from './history.js';
export * from './withdrawal/withdrawal-queue.js';
export * from './auto-approval.js';
export {
  TurnoverEntriesQuerySchema,
  type TurnoverEntriesQuery,
  AdminTurnoverEntriesQuerySchema,
  TurnoverEntriesPageSchema,
  type TurnoverEntriesPage,
  AdminTurnoverEntriesPageSchema,
  type AdminTurnoverEntriesPage,
  ClearTurnoverInputSchema,
  ClearTurnoverResultSchema,
  TurnoverConfigViewSchema,
  type TurnoverConfigView,
  UpdateTurnoverConfigInputSchema,
  type UpdateTurnoverConfigInput,
  BONUS_CREDIT_SOURCE_TYPES,
  BonusCreditSourceTypeSchema,
  type BonusCreditSourceType,
  BONUS_CREDIT_STATUSES,
  BonusCreditStatusSchema,
  type BonusCreditStatus,
} from './turnover.js';
export * from './swap.js';
export * from './on-ramp.js';
export * from './asset.js';
export * from './reconciliation.js';
export * from './address-book/address-book.js';
export * from './custody-sweep.js';

export const walletContract = {
  ...walletBalanceContract,
  ...withdrawalContract,
  ...depositContract,
  ...adjustmentContract,
  ...historyContract,
  ...withdrawalQueueContract,
  ...autoApprovalContract,
  ...turnoverContract,
  ...assetContract,
  ...addressBookContract,
  ...swapContract,
  ...onRampContract,
  ...custodySweepContract,
  ...reconciliationContract,
};
