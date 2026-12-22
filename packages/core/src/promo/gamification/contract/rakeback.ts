import * as z from 'zod';
import {
  CurrencyTickerSchema,
  MoneyAmountSchema,
  UuidSchema,
  RAKEBACK_BASES,
  ContributionPercentSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { PageQuerySchema, paginated } from '@openora/core/contracts/kit';
import { StreakRakebackModeSchema } from './streak.js';
import { oc } from '@orpc/contract';

export const RAKEBACK_ACCRUAL_STATUSES = ['accrued', 'claimed', 'reversed', 'voided'] as const;

export const RakebackAccrualStatusSchema = z.enum(RAKEBACK_ACCRUAL_STATUSES);

export type RakebackAccrualStatus = z.infer<typeof RakebackAccrualStatusSchema>;

export const RAKEBACK_CLAIM_OUTCOMES = ['claimed', 'auto_paid'] as const;

export const RakebackClaimOutcomeSchema = z.enum(RAKEBACK_CLAIM_OUTCOMES);

export type RakebackClaimOutcome = z.infer<typeof RakebackClaimOutcomeSchema>;

export const RAKEBACK_CLAIM_BLOCKERS = [
  'nothing_to_claim',
  'below_minimum',
  'restricted',
  'account_blocked',
] as const;

export const RakebackClaimBlockerSchema = z.enum(RAKEBACK_CLAIM_BLOCKERS);

export type RakebackClaimBlocker = z.infer<typeof RakebackClaimBlockerSchema>;

export const RakebackCurrencyAmountSchema = z.object({
  currency: CurrencyTickerSchema,
  amount: MoneyAmountSchema,
});

export type RakebackCurrencyAmount = z.infer<typeof RakebackCurrencyAmountSchema>;

export const RakebackUnclaimedSchema = RakebackCurrencyAmountSchema.extend({
  referenceAmount: MoneyAmountSchema.nullable(),
});

export type RakebackUnclaimed = z.infer<typeof RakebackUnclaimedSchema>;

const RakebackTotalsShape = {
  unclaimed: z.array(RakebackUnclaimedSchema),
  referenceCurrency: CurrencyTickerSchema,
  referenceTotal: MoneyAmountSchema,
} as const;

export const RakebackSummarySchema = z.object({
  ...RakebackTotalsShape,
  claimMinimum: MoneyAmountSchema,
  claimBlockedBy: RakebackClaimBlockerSchema.nullable(),
  lifetimeClaimed: z.array(RakebackCurrencyAmountSchema),
});

export type RakebackSummary = z.infer<typeof RakebackSummarySchema>;

export const ClaimRakebackInputSchema = z.object({ idempotencyKey: UuidSchema });

export const RakebackClaimResultSchema = z.object({
  claimId: UuidSchema,
  paid: z.array(RakebackCurrencyAmountSchema),
});

export type RakebackClaimResult = z.infer<typeof RakebackClaimResultSchema>;

export const RakebackAccrualSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  currency: CurrencyTickerSchema,
  amount: MoneyAmountSchema,
  stake: MoneyAmountSchema,
  rolledBackStake: MoneyAmountSchema,
  basis: z.enum(RAKEBACK_BASES),
  rtp: z.string().nullable(),
  ratePercent: ContributionPercentSchema,
  boostPercent: ContributionPercentSchema,
  streakMode: StreakRakebackModeSchema.nullable(),
  streakPercent: ContributionPercentSchema.nullable(),
  gameId: z.string().nullable(),
  providerGameKey: z.string().nullable(),
  providerName: z.string().nullable(),
  externalRoundId: z.string().nullable(),
  status: RakebackAccrualStatusSchema,
  claimId: UuidSchema.nullable(),
  voidedBy: UuidSchema.nullable(),
  voidReason: z.string().nullable(),
  createdAt: TimestampSchema,
  settledAt: TimestampSchema.nullable(),
});

export type RakebackAccrual = z.infer<typeof RakebackAccrualSchema>;

export const ListRakebackAccrualsInputSchema = PageQuerySchema.extend({
  userId: UuidSchema.optional(),
  status: RakebackAccrualStatusSchema.optional(),
});

export type ListRakebackAccrualsInput = z.infer<typeof ListRakebackAccrualsInputSchema>;

export const RakebackPlayerSummarySchema = z.object({
  userId: UuidSchema,
  ...RakebackTotalsShape,
  lifetimeClaimed: z.array(RakebackCurrencyAmountSchema),
});

export type RakebackPlayerSummary = z.infer<typeof RakebackPlayerSummarySchema>;

export const RakebackLiabilitySchema = z.object(RakebackTotalsShape);

export type RakebackLiability = z.infer<typeof RakebackLiabilitySchema>;

export const VoidRakebackAccrualInputSchema = z.object({
  accrualId: UuidSchema,
  reason: z.string().trim().min(1).max(500),
});

export type VoidRakebackAccrualInput = z.infer<typeof VoidRakebackAccrualInputSchema>;

export const rakebackContract = {
  summary: oc.route({ method: 'GET', path: '/promo/rakeback' }).output(RakebackSummarySchema),

  claim: oc
    .route({ method: 'POST', path: '/promo/rakeback/claim' })
    .input(ClaimRakebackInputSchema)
    .output(RakebackClaimResultSchema),
};

export const rakebackAdminContract = {
  listAccruals: oc
    .route({ method: 'GET', path: '/backoffice/promo/rakeback/accruals' })
    .input(ListRakebackAccrualsInputSchema)
    .output(paginated(RakebackAccrualSchema)),

  playerSummary: oc
    .route({ method: 'GET', path: '/backoffice/promo/rakeback/players/{userId}' })
    .input(z.object({ userId: UuidSchema }))
    .output(RakebackPlayerSummarySchema),

  liability: oc
    .route({ method: 'GET', path: '/backoffice/promo/rakeback/liability' })
    .output(RakebackLiabilitySchema),

  void: oc
    .route({ method: 'POST', path: '/backoffice/promo/rakeback/accruals/{accrualId}/void' })
    .input(VoidRakebackAccrualInputSchema)
    .output(RakebackAccrualSchema),
};
