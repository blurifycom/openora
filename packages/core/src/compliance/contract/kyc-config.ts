import * as z from 'zod';
import { MoneyAmountSchema, TimestampSchema, UuidSchema } from '@openora/core/contracts';
import { oc } from '@orpc/contract';

const PositiveMoneyAmountSchema = MoneyAmountSchema.refine((v) => Number(v) > 0, {
  message: 'Must be greater than zero',
});

export const GlobalKycConfigSchema = z.object({
  enabled: z.boolean(),
  withdrawalThreshold: MoneyAmountSchema.nullable(),
  cumulativeDepositThreshold: MoneyAmountSchema,
  updatedAt: TimestampSchema.nullable(),
  updatedBy: UuidSchema.nullable(),
});

export type GlobalKycConfig = z.infer<typeof GlobalKycConfigSchema>;

export const SetGlobalKycConfigInputSchema = z
  .object({
    enabled: z.boolean(),
    withdrawalThreshold: PositiveMoneyAmountSchema.nullable().optional(),
    cumulativeDepositThreshold: PositiveMoneyAmountSchema.optional(),
    confirm: z.literal(true),
    expectedUpdatedAt: TimestampSchema.nullable(),
  })
  .strict();

export type SetGlobalKycConfigInput = z.infer<typeof SetGlobalKycConfigInputSchema>;

export const kycConfigContract = {
  getGlobalKycConfig: oc
    .route({ method: 'GET', path: '/compliance/global-kyc' })
    .output(GlobalKycConfigSchema),

  setGlobalKycConfig: oc
    .route({ method: 'PUT', path: '/compliance/global-kyc' })
    .input(SetGlobalKycConfigInputSchema)
    .output(GlobalKycConfigSchema),
};
