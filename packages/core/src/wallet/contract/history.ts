import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  WalletTransactionTypeSchema,
  WALLET_TRANSACTION_TYPES,
  WalletTransactionStatusSchema,
  WALLET_TRANSACTION_STATUSES,
  TimestampSchema,
  WagerProductSchema,
  WAGER_PRODUCTS,
  UuidSchema,
} from '@openora/core/contracts';
import { PageQuerySchema, SortOrderSchema, paginated } from '@openora/core/contracts/kit';
import {
  WalletCurrencyInputSchema,
  WalletTransactionSchema,
  AdminWalletTransactionSchema,
} from './shared.js';

export const WALLET_TX_SORT_BY_VALUES = [
  'createdAt',
  'amount',
  'type',
  'status',
  'currency',
  'rail',
  'reviewedAt',
] as const;

export const WalletTransactionSortBySchema = z.enum(WALLET_TX_SORT_BY_VALUES).default('createdAt');

export type WalletTransactionSortBy = z.infer<typeof WalletTransactionSortBySchema>;

export const WalletTransactionListQuerySchema = PageQuerySchema.extend({
  sortBy: WalletTransactionSortBySchema.optional(),
  sortOrder: SortOrderSchema.default('desc').optional(),
  amountCurrency: WalletCurrencyInputSchema.optional(),
  types: z.array(WalletTransactionTypeSchema).max(WALLET_TRANSACTION_TYPES.length).optional(),
  statuses: z
    .array(WalletTransactionStatusSchema)
    .max(WALLET_TRANSACTION_STATUSES.length)
    .optional(),
  currencies: z.array(WalletCurrencyInputSchema).max(50).optional(),
  from: TimestampSchema.optional(),
  to: TimestampSchema.optional(),
  search: z.string().trim().min(1).max(128).optional(),
  products: z.array(WagerProductSchema).max(WAGER_PRODUCTS.length).optional(),
}).refine((q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to), {
  message: '`from` must not be after `to`',
  path: ['from'],
});

export type WalletTransactionListQuery = z.infer<typeof WalletTransactionListQuerySchema>;

export const ListPlayerTransactionsArgs = WalletTransactionListQuerySchema.safeExtend({
  userId: UuidSchema,
});

export const historyContract = {
  listTransactions: oc
    .route({ method: 'GET', path: '/wallet/transactions' })
    .input(WalletTransactionListQuerySchema)
    .output(paginated(WalletTransactionSchema)),

  listPlayerTransactions: oc
    .route({ method: 'GET', path: '/wallet/transactions/{userId}' })
    .input(ListPlayerTransactionsArgs)
    .output(paginated(AdminWalletTransactionSchema)),
};
