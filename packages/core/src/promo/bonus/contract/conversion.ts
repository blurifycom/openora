import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  WALLET_TRANSFER_CREDIT_KINDS,
  type BonusGrantSource,
  UuidSchema,
  CurrencyTickerSchema,
  MoneyAmountSchema,
  TurnoverEntryStatusSchema,
} from '@openora/core/contracts';

export const TRANSFER_GRANT_SOURCES =
  WALLET_TRANSFER_CREDIT_KINDS satisfies readonly BonusGrantSource[];

export const TransferGrantSourceSchema = z.enum(TRANSFER_GRANT_SOURCES);

export type TransferGrantSource = z.infer<typeof TransferGrantSourceSchema>;

export const ConvertTransferGrantsInputSchema = z.object({
  sources: z.array(TransferGrantSourceSchema).min(1),
  limit: z.number().int().min(1).max(500).default(100),
  dryRun: z.boolean().optional(),
  after: UuidSchema.optional(),
});

export type ConvertTransferGrantsInput = z.infer<typeof ConvertTransferGrantsInputSchema>;

export const ConvertedTransferGrantSchema = z.object({
  grantId: UuidSchema,
  userId: UuidSchema,
  currency: CurrencyTickerSchema,
  cash: MoneyAmountSchema,
  requiredInCurrency: MoneyAmountSchema,
  entryStatus: TurnoverEntryStatusSchema.nullable(),
});

export type ConvertedTransferGrant = z.infer<typeof ConvertedTransferGrantSchema>;

export const TRANSFER_GRANT_CONVERSION_FAILURES = [
  'credit_refused',
  'replay_mismatch',
  'invalid_amount',
  'failed',
] as const;

export const TransferGrantConversionFailureSchema = z.enum(TRANSFER_GRANT_CONVERSION_FAILURES);

export type TransferGrantConversionFailure = z.infer<typeof TransferGrantConversionFailureSchema>;

export const ConvertTransferGrantsResultSchema = z.object({
  converted: z.array(ConvertedTransferGrantSchema),
  failed: z
    .array(z.object({ grantId: UuidSchema, reason: TransferGrantConversionFailureSchema }))
    .optional(),
  skippedOpenRound: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  nextCursor: UuidSchema.nullable(),
});

export type ConvertTransferGrantsResult = z.infer<typeof ConvertTransferGrantsResultSchema>;

export const conversionAdminContract = {
  convertTransferGrants: oc
    .route({ method: 'POST', path: '/backoffice/promo/grants/convert-transfer-grants' })
    .input(ConvertTransferGrantsInputSchema)
    .output(ConvertTransferGrantsResultSchema),
};
