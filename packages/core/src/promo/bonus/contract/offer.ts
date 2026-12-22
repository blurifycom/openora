import * as z from 'zod';
import {
  UuidSchema,
  PromoOfferStatusSchema,
  CurrencyTickerSchema,
  ContributionPercentSchema,
  MoneyAmountSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { BonusGrantTermsSchema } from './grant.js';

export const PromoOfferRulesSchema = z.object({
  firstDepositOnly: z.boolean().default(false),
  freeSpins: z.number().int().positive().optional(),
  periodDays: z.number().int().positive().optional(),
});

export type PromoOfferRules = z.infer<typeof PromoOfferRulesSchema>;

export const ALL_CURRENCIES_DENOMINATION = 'USD';

export const PromoOfferSchema = z.object({
  id: UuidSchema,
  key: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  status: PromoOfferStatusSchema,
  currency: CurrencyTickerSchema,
  allCurrencies: z.boolean(),
  matchPercent: ContributionPercentSchema,
  maxGrantAmount: MoneyAmountSchema,
  minDeposit: MoneyAmountSchema,
  terms: BonusGrantTermsSchema,
  rules: PromoOfferRulesSchema,
  requiresOptIn: z.boolean(),
  validFrom: TimestampSchema.nullable(),
  validUntil: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type PromoOffer = z.infer<typeof PromoOfferSchema>;

export const CreatePromoOfferInputSchema = PromoOfferSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  status: PromoOfferStatusSchema.default('draft'),
  allCurrencies: z.boolean().default(false),
  rules: PromoOfferRulesSchema.default({ firstDepositOnly: false }),
  requiresOptIn: z.boolean().default(true),
  validFrom: TimestampSchema.nullable().default(null),
  validUntil: TimestampSchema.nullable().default(null),
});

export type CreatePromoOfferInput = z.infer<typeof CreatePromoOfferInputSchema>;

export const UpdatePromoOfferInputSchema = PromoOfferSchema.omit({
  id: true,
  key: true,
  createdAt: true,
  updatedAt: true,
})
  .partial()
  .extend({ id: UuidSchema });

export type UpdatePromoOfferInput = z.infer<typeof UpdatePromoOfferInputSchema>;

export const PublicOfferSchema = PromoOfferSchema.pick({
  id: true,
  key: true,
  name: true,
  currency: true,
  allCurrencies: true,
  matchPercent: true,
  maxGrantAmount: true,
  minDeposit: true,
  requiresOptIn: true,
  validUntil: true,
}).extend({
  wageringMultiplier: MoneyAmountSchema,
  expiryDays: BonusGrantTermsSchema.shape.expiryDays,
  maxBet: MoneyAmountSchema.nullable(),
  maxBetRate: MoneyAmountSchema.nullable(),
  maxBetFloor: MoneyAmountSchema.nullable(),
  maxBetCeiling: MoneyAmountSchema.nullable(),
});

export type PublicOffer = z.infer<typeof PublicOfferSchema>;

export const PlayerOfferSchema = PublicOfferSchema.extend({
  optedIn: z.boolean(),
  claimed: z.boolean(),
  accumulatedDeposit: MoneyAmountSchema,
});

export type PlayerOffer = z.infer<typeof PlayerOfferSchema>;
