import * as z from 'zod';
import {
  UuidSchema,
  LimitTypeSchema,
  MoneyAmountSchema,
  CurrencyTickerSchema,
  LimitPeriodSchema,
  TimestampSchema,
  LimitChangeKindSchema,
  CurrencyTickerInputSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const LimitSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  type: LimitTypeSchema,
  amount: MoneyAmountSchema.nullable(),
  minutes: z.number().int().positive().nullable(),
  currency: CurrencyTickerSchema.nullable(),
  period: LimitPeriodSchema,
  createdAt: TimestampSchema,
});

export type Limit = z.infer<typeof LimitSchema>;

export const isConsistentLimit = (v: { type: string; period: string }) =>
  (v.type === 'session') === (v.period === 'session');

export const isConsistentLimitAmount = (v: {
  type: string;
  amount: string | null;
  minutes: number | null;
}) =>
  v.type === 'session'
    ? v.minutes !== null && v.amount === null
    : v.amount !== null && v.minutes === null;

export const isConsistentLimitCurrency = (v: { type: string; currency: string | null }) =>
  v.type === 'session' ? v.currency === null : v.currency !== null;

type LimitConsistencyInput = {
  type: string;
  amount: string | null;
  minutes: number | null;
  currency: string | null;
  period: string;
};

export const withLimitConsistencyRefinements = <T extends z.ZodType<LimitConsistencyInput>>(
  schema: T,
): T =>
  schema
    .refine(isConsistentLimit, {
      message: "type 'session' requires period 'session' and vice versa",
      path: ['period'],
    })
    .refine(isConsistentLimitAmount, {
      message: "type 'session' requires minutes (not amount); other types require amount",
      path: ['amount'],
    })
    .refine(isConsistentLimitCurrency, {
      message: "type 'session' requires no currency; other types require one",
      path: ['currency'],
    });

export const LimitViewSchema = LimitSchema.extend({
  used: MoneyAmountSchema.nullable(),
  remaining: MoneyAmountSchema.nullable(),
  pct: z.number().nullable(),
  pendingKind: LimitChangeKindSchema.nullable(),
  pendingAmount: MoneyAmountSchema.nullable(),
  pendingMinutes: z.number().int().positive().nullable(),
  pendingCurrency: CurrencyTickerSchema.nullable(),
  pendingStatus: z.enum(['waiting', 'ready']).nullable(),
  pendingEffectiveAt: TimestampSchema.nullable(),
  pendingExpiresAt: TimestampSchema.nullable(),
});

export type LimitView = z.infer<typeof LimitViewSchema>;

export const SetPlayerLimitInputSchema = withLimitConsistencyRefinements(
  z.object({
    userId: UuidSchema,
    type: LimitTypeSchema,
    amount: MoneyAmountSchema.nullable(),
    minutes: z.number().int().positive().nullable(),
    currency: CurrencyTickerInputSchema.nullable(),
    period: LimitPeriodSchema,
    reason: z.string().trim().min(1),
    confirm: z.literal(true),
  }),
);

export type SetPlayerLimitInput = z.infer<typeof SetPlayerLimitInputSchema>;

export const rgLimitContract = {
  setPlayerLimit: oc
    .route({ method: 'PUT', path: '/compliance/players/{userId}/limits' })
    .input(SetPlayerLimitInputSchema)
    .output(LimitSchema),
};
