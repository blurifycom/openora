import * as z from 'zod';
import { CurrencyTickerSchema, MoneyAmountSchema, UuidSchema } from '../common.js';
import {
  SportsbookBetLegSchema,
  SportsbookBetResultSchema,
  SportsbookCancelReasonSchema,
  SportsbookDebtCauseSchema,
  SportsbookProviderIdSchema,
  SportsbookProviderNameSchema,
  SportsbookPromotionSchema,
} from '../sportsbook.js';
import { authContextBase } from './shared.js';

const sportsbookBetBase = z.object({
  betId: UuidSchema,
  userId: UuidSchema,
  playerId: UuidSchema.nullable(),
  provider: SportsbookProviderNameSchema,
  providerBetId: SportsbookProviderIdSchema,
  providerTxId: SportsbookProviderIdSchema,
  currency: CurrencyTickerSchema,
  version: z.number().int().positive(),
  auditRecorded: z.literal(true).optional(),
});

export const sportsbookEvents = {
  'sportsbook.bet.placed': sportsbookBetBase.extend({
    stake: MoneyAmountSchema,
    promotion: SportsbookPromotionSchema.optional(),
  }),
  'sportsbook.bet.accepted': sportsbookBetBase.extend({
    potentialPayout: MoneyAmountSchema,
    legs: z.array(SportsbookBetLegSchema).optional(),
    promotionPotential: MoneyAmountSchema.optional(),
  }),
  'sportsbook.bet.cancelled': sportsbookBetBase.extend({
    reason: SportsbookCancelReasonSchema,
    refunded: MoneyAmountSchema,
  }),
  'sportsbook.bet.settled': sportsbookBetBase.extend({
    result: SportsbookBetResultSchema,
    payout: MoneyAmountSchema,
    promotionAmount: MoneyAmountSchema.optional(),
  }),
  'sportsbook.bet.reopened': sportsbookBetBase.extend({
    collected: MoneyAmountSchema,
    shortfall: MoneyAmountSchema,
  }),
  'sportsbook.restriction.changed': authContextBase.extend({
    userId: UuidSchema,
    restricted: z.boolean(),
    reason: z.string().nullable(),
    actorId: UuidSchema,
    auditRecorded: z.literal(true).optional(),
  }),
  'sportsbook.debt.changed': z.object({
    debtId: UuidSchema,
    userId: UuidSchema,
    currency: CurrencyTickerSchema,
    cause: SportsbookDebtCauseSchema,
    amount: MoneyAmountSchema,
    outstanding: MoneyAmountSchema,
    actorId: UuidSchema.nullable(),
    auditRecorded: z.literal(true).optional(),
  }),
} as const;
