import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  UuidSchema,
  MoneyAmountSchema,
  WalletNetworkSchema,
  WalletRailSchema,
  WalletTransactionStatusSchema,
  KycStatusSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';
import {
  WalletCurrencyCodeSchema,
  WalletCurrencyInputSchema,
  TransactionResultSchema,
} from '../shared.js';

export const WITHDRAWAL_SORT_BY_VALUES = [
  'createdAt',
  'amount',
  'status',
  'currency',
  'rail',
  'reviewedAt',
] as const;

export const WithdrawalSortBySchema = z.enum(WITHDRAWAL_SORT_BY_VALUES).default('createdAt');

export type WithdrawalSortBy = z.infer<typeof WithdrawalSortBySchema>;

export const WithdrawalQueueItemSchema = z.object({
  transactionId: UuidSchema,
  userId: UuidSchema,
  playerId: UuidSchema.nullable(),
  username: z.string(),
  amount: MoneyAmountSchema,
  fee: MoneyAmountSchema.nullable(),
  currency: WalletCurrencyCodeSchema,
  network: WalletNetworkSchema.nullable(),
  rail: WalletRailSchema.nullable(),
  status: WalletTransactionStatusSchema,
  kycStatus: KycStatusSchema.nullable(),
  riskTags: z.array(z.string()),
  withdrawalLocked: z.boolean(),
  withdrawalHeld: z.boolean(),
  requestedAt: TimestampSchema,
  destinationAddress: z.string().nullable(),
  destinationTag: z.string().nullable(),
  txHash: z.string().nullable(),
});

export type WithdrawalQueueItem = z.infer<typeof WithdrawalQueueItemSchema>;

export const WithdrawalQueueFilterSchema = PageQuerySchema.extend({
  search: z.string().trim().min(1).max(128).optional(),
  status: WalletTransactionStatusSchema.optional(),
  currency: WalletCurrencyInputSchema.optional(),
  rail: WalletRailSchema.optional(),
  minAmount: MoneyAmountSchema.optional(),
  maxAmount: MoneyAmountSchema.optional(),
  kycStatus: KycStatusSchema.optional(),
  dateFrom: TimestampSchema.optional(),
  dateTo: TimestampSchema.optional(),
  sortBy: WithdrawalSortBySchema.optional(),
  sortOrder: SortOrderSchema.default('desc').optional(),
});

export type WithdrawalQueueFilter = z.infer<typeof WithdrawalQueueFilterSchema>;

export const WithdrawalQueueSummaryFilterSchema = WithdrawalQueueFilterSchema.omit({
  page: true,
  limit: true,
  status: true,
  sortBy: true,
  sortOrder: true,
});

export type WithdrawalQueueSummaryFilter = z.infer<typeof WithdrawalQueueSummaryFilterSchema>;

export const WithdrawalQueueSummarySchema = z.object({
  pendingCount: z.number().int().nonnegative(),
  onHoldCount: z.number().int().nonnegative(),
  queuedTotals: z.array(
    z.object({ currency: WalletCurrencyCodeSchema, amount: MoneyAmountSchema }),
  ),
  avgPendingWaitSeconds: z.number().nonnegative().nullable(),
});

export type WithdrawalQueueSummary = z.infer<typeof WithdrawalQueueSummarySchema>;

export const ApproveWithdrawalInputSchema = z.object({ withdrawalId: UuidSchema });

export const RejectWithdrawalInputSchema = z.object({
  withdrawalId: UuidSchema,
  reason: z.string().min(1),
});

export const withdrawalQueueContract = {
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
};
