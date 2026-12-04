import { MoneyAmountSchema, domainEventSchemas } from '@openora/core/contracts';
import z from 'zod';

export const HighRiskAmountBreachDetailSchema = z.object({
  amount: MoneyAmountSchema,
  threshold: MoneyAmountSchema,
});
export type HighRiskAmountBreachDetail = z.infer<typeof HighRiskAmountBreachDetailSchema>;

export const HighRiskCountBreachDetailSchema = z.object({
  count: z.number().int(),
  thresholdCount: z.number().int(),
  thresholdDays: z.number().int(),
});
export type HighRiskCountBreachDetail = z.infer<typeof HighRiskCountBreachDetailSchema>;

export const AmlScreeningDetailSchema = domainEventSchemas[
  'compliance.aml.high_risk_detected'
].pick({
  source: true,
  referenceId: true,
  riskScore: true,
  category: true,
});
export type AmlScreeningDetail = z.infer<typeof AmlScreeningDetailSchema>;

export const HighRiskAssignMetadataSchema = z.object({
  amountBreach: HighRiskAmountBreachDetailSchema.nullable(),
  countBreach: HighRiskCountBreachDetailSchema.nullable(),
  amlScreening: AmlScreeningDetailSchema.optional(),
});
export type HighRiskAssignMetadata = z.infer<typeof HighRiskAssignMetadataSchema>;

/** @alias */
export const PlayerTagAssignMetadataSchema = HighRiskAssignMetadataSchema;
export type PlayerTagAssignMetadata = z.infer<typeof PlayerTagAssignMetadataSchema>;
