import * as z from 'zod';
import {
  CurrencyTickerInputSchema,
  MONEY_SCALE,
  MoneyAmountSchema,
  SportsbookPromotionTypeSchema,
  CountryCodeSchema,
  CurrencyTickerSchema,
  TimestampSchema,
  BoundedReasonSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const SportsbookCurrencySchema = z.object({
  currency: CurrencyTickerInputSchema,
  decimals: z.int().min(0).max(MONEY_SCALE),
});

export type SportsbookCurrency = z.infer<typeof SportsbookCurrencySchema>;

export const SPORTSBOOK_CONFIG_DEFAULTS = {
  reserveTimeoutSeconds: 300,
  settlementGraceMinutes: 1440,
  sessionTtlMinutes: 240,
} as const;

export const SPORTSBOOK_PROMOTION_FUNDERS = ['operator', 'provider'] as const;

export const SportsbookPromotionFunderSchema = z.enum(SPORTSBOOK_PROMOTION_FUNDERS);

export type SportsbookPromotionFunder = z.infer<typeof SportsbookPromotionFunderSchema>;

const atMost = (max: number) => (record: Record<string, unknown>) =>
  Object.keys(record).length <= max;

export const SportsbookPromotionsConfigSchema = z.object({
  enabled: z.boolean(),
  maxPromotionStakeUsd: MoneyAmountSchema.nullable(),
  funder: z
    .record(SportsbookPromotionTypeSchema, SportsbookPromotionFunderSchema)
    .refine(atMost(200), 'at most 200 promotion types'),
});

export type SportsbookPromotionsConfig = z.infer<typeof SportsbookPromotionsConfigSchema>;

export const SPORTSBOOK_PROMOTIONS_DEFAULTS = {
  enabled: false,
  maxPromotionStakeUsd: null,
  funder: {},
} as const satisfies SportsbookPromotionsConfig;

const configFields = {
  enabled: z.boolean(),
  currencies: z
    .array(SportsbookCurrencySchema)
    .max(50)
    .refine((list) => new Set(list.map((c) => c.currency)).size === list.length, {
      message: 'each currency at most once',
    }),
  blockedCountries: z.array(CountryCodeSchema).max(250),
  reserveTimeoutSeconds: z.int().min(30).max(86_400),
  settlementGraceMinutes: z.int().min(10).max(43_200),
  sessionTtlMinutes: z.int().min(5).max(1_440),
};

export const SportsbookConfigSchema = z.object({
  ...configFields,
  currencies: z.array(SportsbookCurrencySchema.extend({ currency: CurrencyTickerSchema })),
  promotions: SportsbookPromotionsConfigSchema,
  suspended: z.boolean(),
  updatedAt: TimestampSchema.nullable(),
});

export type SportsbookConfig = z.infer<typeof SportsbookConfigSchema>;

export const UpdateSportsbookConfigInputSchema = z.object({
  ...configFields,
  promotions: SportsbookPromotionsConfigSchema.optional(),
});

export type UpdateSportsbookConfigInput = z.infer<typeof UpdateSportsbookConfigInputSchema>;

export const ReasonInputSchema = z.object({ reason: BoundedReasonSchema });

export type ReasonInput = z.infer<typeof ReasonInputSchema>;

export const configAdminContract = {
  getConfig: oc
    .route({ method: 'GET', path: '/backoffice/sportsbook/config' })
    .output(SportsbookConfigSchema),

  updateConfig: oc
    .route({ method: 'PUT', path: '/backoffice/sportsbook/config' })
    .input(UpdateSportsbookConfigInputSchema)
    .output(SportsbookConfigSchema),

  suspend: oc
    .route({ method: 'POST', path: '/backoffice/sportsbook/suspend' })
    .input(ReasonInputSchema)
    .output(SportsbookConfigSchema),

  resume: oc
    .route({ method: 'POST', path: '/backoffice/sportsbook/resume' })
    .input(ReasonInputSchema)
    .output(SportsbookConfigSchema),
};
