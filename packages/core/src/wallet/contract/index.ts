import * as z from 'zod';
import { oc, eventIterator } from '@orpc/contract';
import {
  OnRampOptionsSchema,
  OnRampQuoteSchema,
  WalletRailSchema,
  WalletTransactionStatusSchema,
  WalletTransactionTypeSchema,
  WalletReconciliationFindingKindSchema,
  WalletReconciliationFindingStatusSchema,
  TurnoverSummarySchema,
} from '@openora/core/contracts';
import { PageQuerySchema, paginated } from '@openora/core/contracts/kit';
import {
  ListWithdrawalAddressesInputSchema,
  WithdrawalAddressSchema,
  CreateWithdrawalAddressRequestSchema,
  WithdrawalAddressKeySchema,
} from './address-book/address-book.js';
import {
  ManualWalletAdjustmentInputSchema,
  PendingManualAdjustmentSchema,
  ManualAdjustmentDecisionInputSchema,
  ManualAdjustmentRejectionInputSchema,
} from './adjustment.js';
import {
  PublicWalletAssetSchema,
  WalletAssetSchema,
  CreateWalletAssetInputSchema,
  UpdateWalletAssetInputSchema,
  WalletAssetKeySchema,
} from './asset.js';
import {
  SetAutoWithdrawalRuleInputSchema,
  AutoWithdrawalRuleSchema,
  AutoWithdrawalRuleKeySchema,
  WalletAutoWithdrawalConfigSchema,
  SetWalletAutoWithdrawalConfigInputSchema,
} from './auto-approval.js';
import {
  WalletBalanceSchema,
  WalletBalancesSchema,
  WalletBalanceUpdateSchema,
  SetActiveCurrencyInputSchema,
  ActiveCurrencySchema,
} from './balance.js';
import { DepositInputSchema, DepositAddressInputSchema, DepositAddressSchema } from './deposit.js';
import { WalletTransactionListQuerySchema, ListPlayerTransactionsArgs } from './history.js';
import {
  OnRampQuoteInputSchema,
  OnRampCheckoutInputSchema,
  OnRampCheckoutSchema,
  OnRampOrderInputSchema,
  OnRampOrderSchema,
} from './on-ramp.js';
import {
  ListReconciliationFindingsInputSchema,
  WalletReconciliationFindingListItemSchema,
  ResolveReconciliationFindingInputSchema,
  WalletReconciliationFindingSchema,
} from './reconciliation.js';
import {
  TransactionResultSchema,
  WalletTransactionSchema,
  AdminWalletTransactionSchema,
  PaymentWebhookInputSchema,
  PaymentWebhookOutputSchema,
  PaymentWebhookProviderInputSchema,
  JobRunResultSchema,
} from './shared.js';
import {
  SwapQuoteInputSchema,
  SwapQuoteSchema,
  SwapInputSchema,
  SwapResultSchema,
} from './swap.js';
import {
  TurnoverEntriesQuerySchema,
  TurnoverEntriesPageSchema,
  TurnoverPlayerKeySchema,
  AdminTurnoverEntriesQuerySchema,
  AdminTurnoverEntriesPageSchema,
  ClearTurnoverInputSchema,
  ClearTurnoverResultSchema,
  TurnoverConfigViewSchema,
  UpdateTurnoverConfigInputSchema,
} from './turnover.js';
import {
  WithdrawalQueueFilterSchema,
  WithdrawalQueueItemSchema,
  WithdrawalQueueSummaryFilterSchema,
  WithdrawalQueueSummarySchema,
  ApproveWithdrawalInputSchema,
  RejectWithdrawalInputSchema,
} from './withdrawal/withdrawal-queue.js';
import { WithdrawalAvailabilitySchema, WithdrawInputSchema } from './withdrawal/withdrawal.js';

export {
  OnRampOptionsSchema,
  OnRampQuoteSchema,
  WalletRailSchema,
  WalletTransactionStatusSchema,
  WalletTransactionTypeSchema,
  WalletReconciliationFindingKindSchema,
  WalletReconciliationFindingStatusSchema,
};

export const walletContract = {
  getBalance: oc.route({ method: 'GET', path: '/wallet/balance' }).output(WalletBalanceSchema),

  getBalances: oc.route({ method: 'GET', path: '/wallet/balances' }).output(WalletBalancesSchema),

  getWithdrawalAvailability: oc
    .route({ method: 'GET', path: '/wallet/withdrawal-availability' })
    .output(WithdrawalAvailabilitySchema),

  streamBalance: oc
    .route({ method: 'GET', path: '/wallet/balance/stream' })
    .output(eventIterator(WalletBalanceUpdateSchema)),

  setActiveCurrency: oc
    .route({ method: 'PUT', path: '/wallet/active-currency' })
    .input(SetActiveCurrencyInputSchema)
    .output(ActiveCurrencySchema),

  deposit: oc
    .route({ method: 'POST', path: '/wallet/deposit' })
    .input(DepositInputSchema)
    .output(TransactionResultSchema),

  withdraw: oc
    .route({ method: 'POST', path: '/wallet/withdraw' })
    .input(WithdrawInputSchema)
    .output(TransactionResultSchema),

  manualAdjustment: oc
    .route({ method: 'POST', path: '/wallet/manual-adjustments' })
    .input(ManualWalletAdjustmentInputSchema)
    .output(TransactionResultSchema),

  manualAdjustments: {
    listPending: oc
      .route({ method: 'GET', path: '/wallet/manual-adjustments/pending' })
      .input(PageQuerySchema)
      .output(paginated(PendingManualAdjustmentSchema)),

    approve: oc
      .route({ method: 'POST', path: '/wallet/manual-adjustments/{transactionId}/approve' })
      .input(ManualAdjustmentDecisionInputSchema)
      .output(TransactionResultSchema),

    reject: oc
      .route({ method: 'POST', path: '/wallet/manual-adjustments/{transactionId}/reject' })
      .input(ManualAdjustmentRejectionInputSchema)
      .output(TransactionResultSchema),
  },

  listTransactions: oc
    .route({ method: 'GET', path: '/wallet/transactions' })
    .input(WalletTransactionListQuerySchema)
    .output(paginated(WalletTransactionSchema)),

  listPlayerTransactions: oc
    .route({ method: 'GET', path: '/wallet/transactions/{userId}' })
    .input(ListPlayerTransactionsArgs)
    .output(paginated(AdminWalletTransactionSchema)),

  withdrawals: {
    list: oc
      .route({ method: 'GET', path: '/wallet/withdrawals' })
      .input(WithdrawalQueueFilterSchema)
      .output(paginated(WithdrawalQueueItemSchema)),

    summary: oc
      .route({ method: 'GET', path: '/wallet/withdrawals/summary' })
      .input(WithdrawalQueueSummaryFilterSchema)
      .output(WithdrawalQueueSummarySchema),

    approve: oc
      .route({ method: 'POST', path: '/wallet/withdrawals/{withdrawalId}/approve' })
      .input(ApproveWithdrawalInputSchema)
      .output(TransactionResultSchema),

    reject: oc
      .route({ method: 'POST', path: '/wallet/withdrawals/{withdrawalId}/reject' })
      .input(RejectWithdrawalInputSchema)
      .output(TransactionResultSchema),
  },

  autoWithdrawalRules: {
    set: oc
      .route({ method: 'PUT', path: '/wallet/auto-withdrawal-rules/{userId}' })
      .input(SetAutoWithdrawalRuleInputSchema)
      .output(AutoWithdrawalRuleSchema),

    get: oc
      .route({ method: 'GET', path: '/wallet/auto-withdrawal-rules/{userId}' })
      .input(AutoWithdrawalRuleKeySchema)
      .output(AutoWithdrawalRuleSchema.nullable()),

    delete: oc
      .route({ method: 'DELETE', path: '/wallet/auto-withdrawal-rules/{userId}' })
      .input(AutoWithdrawalRuleKeySchema)
      .output(z.boolean()),
  },

  autoWithdrawalConfig: {
    get: oc
      .route({ method: 'GET', path: '/wallet/auto-withdrawal-config' })
      .output(WalletAutoWithdrawalConfigSchema),

    set: oc
      .route({ method: 'PUT', path: '/wallet/auto-withdrawal-config' })
      .input(SetWalletAutoWithdrawalConfigInputSchema)
      .output(WalletAutoWithdrawalConfigSchema),
  },

  turnover: {
    get: oc
      .route({ method: 'GET', path: '/wallet/turnover', summary: 'Read own turnover requirement' })
      .output(TurnoverSummarySchema),

    entries: oc
      .route({
        method: 'GET',
        path: '/wallet/turnover/entries',
        summary: 'List own turnover entries',
      })
      .input(TurnoverEntriesQuerySchema)
      .output(TurnoverEntriesPageSchema),
  },

  admin: {
    turnover: {
      get: oc
        .route({
          method: 'GET',
          path: '/wallet/admin/players/{userId}/turnover',
          summary: "Read a player's turnover requirement",
        })
        .input(TurnoverPlayerKeySchema)
        .output(TurnoverSummarySchema),

      entries: oc
        .route({
          method: 'GET',
          path: '/wallet/admin/players/{userId}/turnover/entries',
          summary: "List a player's turnover entries",
        })
        .input(AdminTurnoverEntriesQuerySchema)
        .output(AdminTurnoverEntriesPageSchema),

      clear: oc
        .route({
          method: 'POST',
          path: '/wallet/admin/players/{userId}/turnover/clear',
          summary: "Clear a player's turnover requirement",
        })
        .input(ClearTurnoverInputSchema)
        .output(ClearTurnoverResultSchema),
    },

    turnoverConfig: {
      get: oc
        .route({
          method: 'GET',
          path: '/wallet/admin/turnover-config',
          summary: 'Read the turnover settings',
        })
        .output(TurnoverConfigViewSchema),

      update: oc
        .route({
          method: 'PUT',
          path: '/wallet/admin/turnover-config',
          summary: 'Override turnover product percents',
        })
        .input(UpdateTurnoverConfigInputSchema)
        .output(TurnoverConfigViewSchema),
    },
  },

  listAssets: oc
    .route({ method: 'GET', path: '/wallet/assets' })
    .output(z.array(PublicWalletAssetSchema)),

  assets: {
    list: oc
      .route({ method: 'GET', path: '/wallet/admin/assets' })
      .output(z.array(WalletAssetSchema)),

    create: oc
      .route({ method: 'POST', path: '/wallet/admin/assets' })
      .input(CreateWalletAssetInputSchema)
      .output(WalletAssetSchema),

    update: oc
      .route({ method: 'PUT', path: '/wallet/admin/assets/{currency}/{network}' })
      .input(UpdateWalletAssetInputSchema)
      .output(WalletAssetSchema),

    delete: oc
      .route({ method: 'DELETE', path: '/wallet/admin/assets/{currency}/{network}' })
      .input(WalletAssetKeySchema)
      .output(z.boolean()),
  },

  withdrawalAddresses: {
    list: oc
      .route({ method: 'GET', path: '/wallet/withdrawal-addresses' })
      .input(ListWithdrawalAddressesInputSchema)
      .output(z.array(WithdrawalAddressSchema)),

    create: oc
      .route({ method: 'POST', path: '/wallet/withdrawal-addresses' })
      .input(CreateWithdrawalAddressRequestSchema)
      .output(WithdrawalAddressSchema),

    delete: oc
      .route({ method: 'DELETE', path: '/wallet/withdrawal-addresses/{id}' })
      .input(WithdrawalAddressKeySchema)
      .output(z.boolean()),
  },

  deposits: {
    getAddress: oc
      .route({ method: 'POST', path: '/wallet/deposits/address' })
      .input(DepositAddressInputSchema)
      .output(DepositAddressSchema),
  },

  swap: {
    quote: oc
      .route({ method: 'POST', path: '/wallet/swap/quote', summary: 'Price a currency swap' })
      .input(SwapQuoteInputSchema)
      .output(SwapQuoteSchema),

    execute: oc
      .route({ method: 'POST', path: '/wallet/swap', summary: 'Swap between own balances' })
      .input(SwapInputSchema)
      .output(SwapResultSchema),

    webhook: oc
      .route({ method: 'POST', path: '/wallet/swap/webhook' })
      .input(PaymentWebhookInputSchema)
      .output(PaymentWebhookOutputSchema),
  },

  onRamp: {
    options: oc
      .route({
        method: 'GET',
        path: '/wallet/on-ramp/options',
        summary: 'List on-ramp fiats and assets',
      })
      .output(OnRampOptionsSchema),

    quote: oc
      .route({ method: 'POST', path: '/wallet/on-ramp/quote', summary: 'Price a crypto purchase' })
      .input(OnRampQuoteInputSchema)
      .output(z.array(OnRampQuoteSchema)),

    checkout: oc
      .route({
        method: 'POST',
        path: '/wallet/on-ramp/checkout',
        summary: 'Open a crypto purchase',
      })
      .input(OnRampCheckoutInputSchema)
      .output(OnRampCheckoutSchema),

    order: oc
      .route({
        method: 'GET',
        path: '/wallet/on-ramp/orders/{purchaseId}',
        summary: 'Read a crypto purchase status',
      })
      .input(OnRampOrderInputSchema)
      .output(OnRampOrderSchema),

    webhook: oc
      .route({ method: 'POST', path: '/wallet/on-ramp/webhook' })
      .input(PaymentWebhookInputSchema)
      .output(PaymentWebhookOutputSchema),
  },

  webhook: oc
    .route({ method: 'POST', path: '/wallet/webhook' })
    .input(PaymentWebhookInputSchema)
    .output(PaymentWebhookOutputSchema),

  webhookForProvider: oc
    .route({ method: 'POST', path: '/wallet/webhook/{provider}' })
    .input(PaymentWebhookProviderInputSchema)
    .output(PaymentWebhookOutputSchema),

  custody: {
    sweep: {
      run: oc
        .route({
          method: 'POST',
          path: '/wallet/custody/sweep/run',
          summary: 'Enqueue a custody sweep cycle',
        })
        .output(JobRunResultSchema),
    },
  },

  reconciliation: {
    list: oc
      .route({
        method: 'GET',
        path: '/wallet/reconciliation',
        summary: 'List reconciliation findings',
      })
      .input(ListReconciliationFindingsInputSchema)
      .output(paginated(WalletReconciliationFindingListItemSchema)),

    resolve: oc
      .route({
        method: 'POST',
        path: '/wallet/reconciliation/{id}/resolve',
        summary:
          'Resolve a reconciliation finding as credited, released, refunded, dismissed or rebaselined',
        description:
          'The outcomes a finding allows depend on its kind; a ledger invariant finding allows only rebaselined or dismissed.',
      })
      .input(ResolveReconciliationFindingInputSchema)
      .output(WalletReconciliationFindingSchema),

    run: oc
      .route({
        method: 'POST',
        path: '/wallet/reconciliation/run',
        summary: 'Enqueue a reconciliation run',
      })
      .output(JobRunResultSchema),

    ledgerInvariant: oc
      .route({
        method: 'POST',
        path: '/wallet/reconciliation/ledger-invariant',
        summary: 'Enqueue a ledger invariant scan, optionally baselining legacy wallets first',
      })
      .input(z.object({ backfillBaselines: z.boolean().default(false) }))
      .output(JobRunResultSchema),
  },
};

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
