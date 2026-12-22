import * as z from 'zod';
import {
  UuidSchema,
  TurnoverEntrySchema,
  AdminTurnoverEntrySchema,
  TurnoverSummarySchema,
  MoneyAmountSchema,
  TurnoverCreditTypeSchema,
  WagerProductSchema,
  TurnoverPercentSchema,
} from '@openora/core/contracts';

export const TurnoverEntriesQuerySchema = z.object({
  cursor: UuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type TurnoverEntriesQuery = z.infer<typeof TurnoverEntriesQuerySchema>;

export const TurnoverPlayerKeySchema = z.object({ userId: UuidSchema });

export const AdminTurnoverEntriesQuerySchema = TurnoverEntriesQuerySchema.extend(
  TurnoverPlayerKeySchema.shape,
);

export const TurnoverEntriesPageSchema = z.object({
  items: z.array(TurnoverEntrySchema),
  nextCursor: UuidSchema.nullable(),
});

export type TurnoverEntriesPage = z.infer<typeof TurnoverEntriesPageSchema>;

export const AdminTurnoverEntriesPageSchema = z.object({
  items: z.array(AdminTurnoverEntrySchema),
  nextCursor: UuidSchema.nullable(),
});

export type AdminTurnoverEntriesPage = z.infer<typeof AdminTurnoverEntriesPageSchema>;

export const ClearTurnoverInputSchema = TurnoverPlayerKeySchema.extend({
  reason: z.string().trim().min(3).max(500),
});

export const ClearTurnoverResultSchema = z.object({
  cleared: z.boolean(),
  summary: TurnoverSummarySchema,
});

export const TurnoverConfigViewSchema = z.object({
  multiplier: MoneyAmountSchema,
  creditTypes: z.array(TurnoverCreditTypeSchema),
  countAtSettle: z.array(WagerProductSchema),
  dustThreshold: MoneyAmountSchema,
  pivotCurrency: z.string(),
  productPercent: z.record(WagerProductSchema, TurnoverPercentSchema),
  overrides: z.partialRecord(WagerProductSchema, TurnoverPercentSchema),
});

export type TurnoverConfigView = z.infer<typeof TurnoverConfigViewSchema>;

export const UpdateTurnoverConfigInputSchema = z.object({
  productPercent: z.partialRecord(WagerProductSchema, TurnoverPercentSchema.nullable()),
});

export type UpdateTurnoverConfigInput = z.infer<typeof UpdateTurnoverConfigInputSchema>;

export const BONUS_CREDIT_SOURCE_TYPES = ['gift', 'rain'] as const;

export const BonusCreditSourceTypeSchema = z.enum(BONUS_CREDIT_SOURCE_TYPES);

export type BonusCreditSourceType = z.infer<typeof BonusCreditSourceTypeSchema>;

export const BONUS_CREDIT_STATUSES = ['active', 'completed'] as const;

export const BonusCreditStatusSchema = z.enum(BONUS_CREDIT_STATUSES);

export type BonusCreditStatus = z.infer<typeof BonusCreditStatusSchema>;
