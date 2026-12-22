import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  UuidSchema,
  MoneyAmountSchema,
  TimestampSchema,
  TagKeySchema,
} from '@openora/core/contracts';
import { PositiveWalletAmountSchema } from './shared.js';

export const AutoWithdrawalRuleSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  threshold: MoneyAmountSchema,
  reason: z.string(),
  createdBy: UuidSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type AutoWithdrawalRule = z.infer<typeof AutoWithdrawalRuleSchema>;

export const SetAutoWithdrawalRuleInputSchema = z.object({
  userId: UuidSchema,
  threshold: PositiveWalletAmountSchema,
  reason: z.string().min(1),
});

export const AutoWithdrawalRuleKeySchema = z.object({ userId: UuidSchema });

const VelocityCountSchema = z.number().int().positive().max(1000);

const VelocityWindowHoursSchema = z.number().int().positive().max(720);

export const WalletAutoWithdrawalConfigSchema = z.object({
  id: UuidSchema,
  fiatThreshold: MoneyAmountSchema,
  cryptoThreshold: MoneyAmountSchema,
  excludeRiskFlags: z.array(TagKeySchema),
  velocityCount: VelocityCountSchema.nullable(),
  velocityWindowHours: VelocityWindowHoursSchema,
  updatedBy: UuidSchema.nullable(),
  updatedAt: TimestampSchema,
  createdAt: TimestampSchema,
});

export type WalletAutoWithdrawalConfig = z.infer<typeof WalletAutoWithdrawalConfigSchema>;

const WalletAutoWithdrawalThresholdSchema = MoneyAmountSchema.refine(
  (v) => (v.split('.').at(0) ?? '').length <= 10,
  { message: 'must have at most 10 integer digits' },
);

export const SetWalletAutoWithdrawalConfigInputSchema = z.object({
  fiatThreshold: WalletAutoWithdrawalThresholdSchema,
  cryptoThreshold: WalletAutoWithdrawalThresholdSchema,
  excludeRiskFlags: z.array(TagKeySchema),
  velocityCount: VelocityCountSchema.nullable(),
  velocityWindowHours: VelocityWindowHoursSchema,
});

export const autoApprovalContract = {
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
};
