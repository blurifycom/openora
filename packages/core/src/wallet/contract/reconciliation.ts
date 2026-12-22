import * as z from 'zod';
import {
  UuidSchema,
  WalletReconciliationFindingKindSchema,
  WalletNetworkSchema,
  MoneyAmountSchema,
  WalletReconciliationFindingStatusSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { PageQuerySchema } from '@openora/core/contracts/kit';
import { WalletCurrencyCodeSchema, PositiveMoneyAmountSchema } from './shared.js';

export const WalletReconciliationFindingSchema = z.object({
  id: UuidSchema,
  runId: UuidSchema,
  providerName: z.string(),
  kind: WalletReconciliationFindingKindSchema,
  currency: WalletCurrencyCodeSchema.nullable(),
  network: WalletNetworkSchema.nullable(),
  amount: MoneyAmountSchema.nullable(),
  address: z.string().nullable(),
  tag: z.string().nullable(),
  txHash: z.string().nullable(),
  sourceAddress: z.string().nullable(),
  externalId: z.string().nullable(),
  transactionId: UuidSchema.nullable(),
  detail: z.string().nullable(),
  status: WalletReconciliationFindingStatusSchema,
  resolvedBy: UuidSchema.nullable(),
  resolvedAt: TimestampSchema.nullable(),
  resolutionNote: z.string().nullable(),
  createdAt: TimestampSchema,
});

export type WalletReconciliationFinding = z.infer<typeof WalletReconciliationFindingSchema>;

export const WalletReconciliationFindingListItemSchema = WalletReconciliationFindingSchema.extend({
  playerId: UuidSchema.nullable(),
});

export type WalletReconciliationFindingListItem = z.infer<
  typeof WalletReconciliationFindingListItemSchema
>;

export const ListReconciliationFindingsInputSchema = PageQuerySchema.extend({
  status: WalletReconciliationFindingStatusSchema.optional(),
  kind: WalletReconciliationFindingKindSchema.optional(),
  providerName: z.string().optional(),
});

export type ListReconciliationFindingsInput = z.infer<typeof ListReconciliationFindingsInputSchema>;

export const ReconciliationResolutionSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('credited'),
    transactionId: UuidSchema.optional(),
    userId: UuidSchema.optional(),
  }),
  z.object({ outcome: z.literal('released') }),
  z.object({
    outcome: z.literal('refunded'),
    amount: PositiveMoneyAmountSchema,
    txHash: z.string().trim().min(1).max(200),
    destinationAddress: z.string().trim().min(1).max(200),
    note: z.string().trim().min(1).optional(),
  }),
  z.object({ outcome: z.literal('dismissed'), note: z.string().trim().min(1) }),
  z.object({ outcome: z.literal('rebaselined'), note: z.string().trim().min(1) }),
]);

export type ReconciliationResolution = z.infer<typeof ReconciliationResolutionSchema>;

export const ResolveReconciliationFindingInputSchema = z.object({
  id: UuidSchema,
  resolution: ReconciliationResolutionSchema,
});

export type ResolveReconciliationFindingInput = z.infer<
  typeof ResolveReconciliationFindingInputSchema
>;
