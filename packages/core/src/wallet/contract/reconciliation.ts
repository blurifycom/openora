import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  UuidSchema,
  WalletReconciliationFindingKindSchema,
  WalletNetworkSchema,
  MoneyAmountSchema,
  WalletReconciliationFindingStatusSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { PageQuerySchema, paginated } from '@openora/core/contracts/kit';
import {
  WalletCurrencyCodeSchema,
  PositiveWalletAmountSchema,
  JobRunResultSchema,
} from './shared.js';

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
    amount: PositiveWalletAmountSchema,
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

export const reconciliationContract = {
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
