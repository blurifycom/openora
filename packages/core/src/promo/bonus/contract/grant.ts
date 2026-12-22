import { oc } from '@orpc/contract';
import {
  paginated,
  MoneyAmountSchema,
  UuidSchema,
  WagerProductSchema,
  CurrencyTickerSchema,
  BonusGrantSourceSchema,
  BonusGrantStatusSchema,
  BonusForfeitReasonSchema,
  TimestampSchema,
  BONUS_GRANT_ENTRY_TYPES,
  SignedMoneyAmountSchema,
  PageQuerySchema,
} from '@openora/core/contracts';
import * as z from 'zod';
import { BonusFundSettingsSchema } from './funds.js';

const PositiveMoneyAmountSchema = MoneyAmountSchema.refine(
  (amount) => /[1-9]/.test(amount),
  'must be above zero',
);

export const BonusGrantTermsSchema = z.object({
  wageringMultiplier: MoneyAmountSchema,
  expiryDays: z.number().int().positive().max(365),
  weightProfileId: UuidSchema.optional(),
  maxBet: MoneyAmountSchema.nullable().optional(),
  maxBetRate: PositiveMoneyAmountSchema.nullable().optional(),
  maxBetFloor: PositiveMoneyAmountSchema.nullable().optional(),
  maxBetCeiling: PositiveMoneyAmountSchema.nullable().optional(),
  maxBetExemptProducts: z.array(WagerProductSchema).optional(),
  maxWinMultiplier: MoneyAmountSchema.nullable().optional(),
  excludedProducts: z.array(WagerProductSchema).optional(),
  funds: BonusFundSettingsSchema.optional(),
  allowPlayerForfeit: z.boolean().optional(),
});

export const PlayerGrantSchema = z.object({
  id: UuidSchema,
  offerId: UuidSchema.nullable(),
  offerKey: z.string().nullable(),
  offerName: z.string().nullable(),
  currency: CurrencyTickerSchema,
  source: BonusGrantSourceSchema,
  sourceRef: z.string(),
  status: BonusGrantStatusSchema,
  grantedAmount: MoneyAmountSchema,
  bonusBalance: MoneyAmountSchema,
  wageringRequired: MoneyAmountSchema,
  wageringProgress: MoneyAmountSchema,
  pendingWagered: MoneyAmountSchema.optional(),
  linkedCash: MoneyAmountSchema,
  unlinkedCash: MoneyAmountSchema,
  forfeitReason: BonusForfeitReasonSchema.nullable(),
  maxBet: MoneyAmountSchema.nullable(),
  playerForfeitable: z.boolean(),
  expiresAt: TimestampSchema,
  activatedAt: TimestampSchema.nullable(),
  closedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
});

export type PlayerGrant = z.infer<typeof PlayerGrantSchema>;

export const AdminGrantSchema = PlayerGrantSchema.extend({
  userId: UuidSchema,
  forfeitedBy: z
    .object({ id: UuidSchema, name: z.string().nullable(), email: z.string().nullable() })
    .nullable(),
  forfeitNote: z.string().nullable(),
  closedAmount: MoneyAmountSchema.nullable(),
});

export type AdminGrant = z.infer<typeof AdminGrantSchema>;

export const ForfeitGrantInputSchema = z.object({
  id: UuidSchema,
  note: z.string().trim().min(10).max(500),
});

export const PlayerGrantEntrySchema = z.object({
  id: UuidSchema,
  type: z.enum(BONUS_GRANT_ENTRY_TYPES),
  currency: CurrencyTickerSchema,
  bonusAmount: SignedMoneyAmountSchema,
  realAmount: MoneyAmountSchema,
  wageringDelta: SignedMoneyAmountSchema,
  balanceAfter: MoneyAmountSchema,
  createdAt: TimestampSchema,
});

export type PlayerGrantEntry = z.infer<typeof PlayerGrantEntrySchema>;

export const ListPlayerGrantsInputSchema = z.object({
  ...PageQuerySchema.shape,
  status: BonusGrantStatusSchema.optional(),
});

export const grantContract = {
  list: oc
    .route({ method: 'GET', path: '/promo/grants' })
    .input(ListPlayerGrantsInputSchema)
    .output(paginated(PlayerGrantSchema)),

  get: oc
    .route({ method: 'GET', path: '/promo/grants/{id}' })
    .input(z.object({ id: UuidSchema }))
    .output(PlayerGrantSchema),

  activate: oc
    .route({ method: 'POST', path: '/promo/grants/{id}/activate' })
    .input(z.object({ id: UuidSchema }))
    .output(PlayerGrantSchema),

  entries: oc
    .route({ method: 'GET', path: '/promo/grants/{id}/entries' })
    .input(z.object({ id: UuidSchema, ...PageQuerySchema.shape }))
    .output(paginated(PlayerGrantEntrySchema)),

  forfeit: oc
    .route({ method: 'POST', path: '/promo/grants/{id}/forfeit' })
    .input(z.object({ id: UuidSchema }))
    .output(PlayerGrantSchema),
};

export const grantAdminContract = {
  list: oc
    .route({ method: 'GET', path: '/backoffice/promo/players/{userId}/grants' })
    .input(z.object({ userId: UuidSchema, ...PageQuerySchema.shape }))
    .output(z.array(AdminGrantSchema)),

  forfeit: oc
    .route({ method: 'POST', path: '/backoffice/promo/grants/{id}/forfeit' })
    .input(ForfeitGrantInputSchema)
    .output(AdminGrantSchema),
};
