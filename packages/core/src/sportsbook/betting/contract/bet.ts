import * as z from 'zod';
import {
  UuidSchema,
  SportsbookProviderNameSchema,
  SportsbookProviderIdSchema,
  CurrencyTickerSchema,
  SportsbookBetStatusSchema,
  SportsbookBetResultSchema,
  MoneyAmountSchema,
  SportsbookBetLegSchema,
  TimestampSchema,
  SportsbookPromotionTypeSchema,
  SportsbookCancelReasonSchema,
  PageQuerySchema,
  SportsbookProviderBetStatusSchema,
  DateRangeSchema,
  UserIdInputSchema,
  SignedMoneyAmountSchema,
  paginated,
  IdInputSchema,
} from '@openora/core/contracts';
import { SportsbookPromotionFunderSchema } from './config.js';
import { oc } from '@orpc/contract';

export const SPORTSBOOK_TRANSACTION_KINDS = [
  'reserve',
  'confirm',
  'cancel',
  'settle',
  'reopen',
] as const;

export const SportsbookTransactionKindSchema = z.enum(SPORTSBOOK_TRANSACTION_KINDS);

export type SportsbookTransactionKind = z.infer<typeof SportsbookTransactionKindSchema>;

export const SportsbookBetSchema = z.object({
  id: UuidSchema,
  provider: SportsbookProviderNameSchema,
  providerBetId: SportsbookProviderIdSchema,
  currency: CurrencyTickerSchema,
  status: SportsbookBetStatusSchema,
  result: SportsbookBetResultSchema.nullable(),
  stake: MoneyAmountSchema,
  potentialPayout: MoneyAmountSchema,
  payoutTotal: MoneyAmountSchema,
  version: z.int(),
  legs: z.array(SportsbookBetLegSchema),
  lastLegStartsAt: TimestampSchema,
  createdAt: TimestampSchema,
  acceptedAt: TimestampSchema.nullable(),
  settledAt: TimestampSchema.nullable(),
  cancelledAt: TimestampSchema.nullable(),
});

export type SportsbookBet = z.infer<typeof SportsbookBetSchema>;

export const AdminSportsbookBetSchema = SportsbookBetSchema.extend({
  userId: UuidSchema,
  sessionId: UuidSchema,
  cashStake: MoneyAmountSchema,
  voidPayout: MoneyAmountSchema,
  maxLossRefund: MoneyAmountSchema,
  promotionType: SportsbookPromotionTypeSchema.nullable(),
  promotionId: SportsbookProviderIdSchema.nullable(),
  promotionFunder: SportsbookPromotionFunderSchema.nullable(),
  promotionPotential: MoneyAmountSchema.nullable(),
  promotionPaid: MoneyAmountSchema,
});

export type AdminSportsbookBet = z.infer<typeof AdminSportsbookBetSchema>;

export const SportsbookBetTransactionSchema = z.object({
  id: UuidSchema,
  providerTxId: SportsbookProviderIdSchema,
  kind: SportsbookTransactionKindSchema,
  amount: MoneyAmountSchema,
  potentialPayout: MoneyAmountSchema.nullable(),
  legs: z.array(SportsbookBetLegSchema).nullable(),
  promotionPotential: MoneyAmountSchema.nullable(),
  betVersion: z.int(),
  result: SportsbookBetResultSchema.nullable(),
  cancelReason: SportsbookCancelReasonSchema.nullable(),
  walletTransactionIds: z.array(UuidSchema),
  balanceAfter: MoneyAmountSchema.nullable(),
  promotionAmount: MoneyAmountSchema.nullable(),
  createdAt: TimestampSchema,
});

export type SportsbookBetTransaction = z.infer<typeof SportsbookBetTransactionSchema>;

export const AdminSportsbookBetDetailSchema = AdminSportsbookBetSchema.extend({
  transactions: z.array(SportsbookBetTransactionSchema),
  providerStatusLookup: z.boolean(),
});

export type AdminSportsbookBetDetail = z.infer<typeof AdminSportsbookBetDetailSchema>;

export const ListSportsbookBetsInputSchema = PageQuerySchema.extend({
  status: SportsbookBetStatusSchema.optional(),
});

export type ListSportsbookBetsInput = z.infer<typeof ListSportsbookBetsInputSchema>;

export const ListAdminSportsbookBetsInputSchema = ListSportsbookBetsInputSchema.extend({
  userId: UuidSchema.optional(),
  provider: SportsbookProviderNameSchema.optional(),
  providerBetId: SportsbookProviderIdSchema.optional(),
}).refine((input) => !input.providerBetId || input.provider, {
  message: 'providerBetId needs provider',
  path: ['provider'],
});

export type ListAdminSportsbookBetsInput = z.infer<typeof ListAdminSportsbookBetsInputSchema>;

export const SportsbookBetByTransactionInputSchema = z.object({ transactionId: UuidSchema });

export type SportsbookBetByTransactionInput = z.infer<typeof SportsbookBetByTransactionInputSchema>;

export const AlignSportsbookBetOutputSchema = z.object({
  bet: AdminSportsbookBetSchema,
  providerStatus: SportsbookProviderBetStatusSchema,
  applied: z.array(SportsbookTransactionKindSchema),
});

export type AlignSportsbookBetOutput = z.infer<typeof AlignSportsbookBetOutputSchema>;

export const SportsbookPlayerSummaryInputSchema = DateRangeSchema.extend(UserIdInputSchema.shape);

export type SportsbookPlayerSummaryInput = z.infer<typeof SportsbookPlayerSummaryInputSchema>;

export const SportsbookPlayerSummaryRowSchema = z.object({
  currency: CurrencyTickerSchema,
  bets: z.int().nonnegative(),
  stake: MoneyAmountSchema,
  cashStake: MoneyAmountSchema,
  promotionStake: MoneyAmountSchema,
  payout: MoneyAmountSchema,
  cashPayout: MoneyAmountSchema,
  promotionPayout: MoneyAmountSchema,
  netResult: SignedMoneyAmountSchema,
  openExposure: MoneyAmountSchema,
});

export type SportsbookPlayerSummaryRow = z.infer<typeof SportsbookPlayerSummaryRowSchema>;

export const betContract = {
  getBetByTransaction: oc
    .route({ method: 'GET', path: '/sportsbook/bets/by-transaction/{transactionId}' })
    .input(SportsbookBetByTransactionInputSchema)
    .output(SportsbookBetSchema),

  listBets: oc
    .route({ method: 'GET', path: '/sportsbook/bets' })
    .input(ListSportsbookBetsInputSchema)
    .output(paginated(SportsbookBetSchema)),

  getBet: oc
    .route({ method: 'GET', path: '/sportsbook/bets/{id}' })
    .input(IdInputSchema)
    .output(SportsbookBetSchema),
};

export const betAdminContract = {
  adminListBets: oc
    .route({ method: 'GET', path: '/backoffice/sportsbook/bets' })
    .input(ListAdminSportsbookBetsInputSchema)
    .output(paginated(AdminSportsbookBetSchema)),

  adminGetBet: oc
    .route({ method: 'GET', path: '/backoffice/sportsbook/bets/{id}' })
    .input(IdInputSchema)
    .output(AdminSportsbookBetDetailSchema),

  alignBet: oc
    .route({ method: 'POST', path: '/backoffice/sportsbook/bets/{id}/align' })
    .input(IdInputSchema)
    .output(AlignSportsbookBetOutputSchema),

  playerSummary: oc
    .route({
      method: 'GET',
      path: '/backoffice/sportsbook/players/{userId}/summary',
      summary: "A player's sportsbook activity by currency, not revenue",
    })
    .input(SportsbookPlayerSummaryInputSchema)
    .output(z.array(SportsbookPlayerSummaryRowSchema)),
};
