import * as z from 'zod';
import { CurrencyTickerSchema, MoneyAmountSchema, TimestampSchema, UuidSchema } from '../common.js';
import {
  LimitTypeSchema,
  LimitPeriodSchema,
  LimitChangeKindSchema,
  RgInitiatorSchema,
  ExclusionKindSchema,
} from '../compliance.js';
import { authContextBase, actorReasonBase } from './shared.js';

const limitChangeBase = authContextBase.extend({
  userId: UuidSchema,
  playerId: UuidSchema.nullable(),
  limitId: UuidSchema,
  type: LimitTypeSchema,
  period: LimitPeriodSchema,
  kind: LimitChangeKindSchema,
  previousAmount: MoneyAmountSchema.nullable(),
  previousMinutes: z.number().int().nullable(),
  requestedAmount: MoneyAmountSchema.nullable(),
  requestedMinutes: z.number().int().nullable(),
  currency: CurrencyTickerSchema.nullable().default(null),
  previousCurrency: CurrencyTickerSchema.nullable().default(null),
});

export const rgEvents = {
  'rg.limit.set': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    actorId: UuidSchema,
    limitId: UuidSchema,
    type: LimitTypeSchema,
    period: LimitPeriodSchema,
    amount: MoneyAmountSchema.nullable(),
    minutes: z.number().int().nullable(),
    previousAmount: MoneyAmountSchema.nullable(),
    previousMinutes: z.number().int().nullable(),
    currency: CurrencyTickerSchema.nullable(),
    previousCurrency: CurrencyTickerSchema.nullable().default(null),
    initiatedBy: RgInitiatorSchema,
    reason: z.string().nullable(),
  }),
  'rg.limit.change_requested': limitChangeBase.extend({
    actorId: UuidSchema,
    effectiveAt: TimestampSchema,
    expiresAt: TimestampSchema,
    initiatedBy: RgInitiatorSchema,
  }),
  'rg.limit.change_confirmed': limitChangeBase.extend({
    actorId: UuidSchema,
    initiatedBy: RgInitiatorSchema,
  }),
  'rg.limit.change_cancelled': limitChangeBase.extend({
    actorId: UuidSchema,
    initiatedBy: RgInitiatorSchema,
  }),
  'rg.limit.change_expired': limitChangeBase.extend({ expiresAt: TimestampSchema }),
  'rg.cooling_off.activated': actorReasonBase
    .extend({
      userId: UuidSchema,
      playerId: UuidSchema.nullable(),
      exclusionId: UuidSchema,
      expiresAt: TimestampSchema,
      initiatedBy: RgInitiatorSchema,
    })
    .extend(authContextBase.shape),
  'rg.self_exclusion.activated': actorReasonBase
    .extend({
      userId: UuidSchema,
      playerId: UuidSchema.nullable(),
      exclusionId: UuidSchema,
      isPermanent: z.boolean(),
      durationMonths: z.number().int().nullable(),
      expiresAt: TimestampSchema.nullable(),
      initiatedBy: RgInitiatorSchema,
    })
    .extend(authContextBase.shape),
  'rg.self_exclusion.lifted': actorReasonBase
    .extend({
      userId: UuidSchema,
      playerId: UuidSchema.nullable(),
      exclusionId: UuidSchema,
      kind: ExclusionKindSchema,
    })
    .extend(authContextBase.shape),
  'rg.cooling_off.lifted': actorReasonBase
    .extend({ userId: UuidSchema, playerId: UuidSchema.nullable(), exclusionId: UuidSchema })
    .extend(authContextBase.shape),
  'rg.cooling_off.expired': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    exclusionId: UuidSchema,
    expiresAt: TimestampSchema,
  }),
  'rg.exclusion.login_blocked': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
} as const;
