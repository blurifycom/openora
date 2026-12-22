import * as z from 'zod';
import {
  UuidSchema,
  CurrencyTickerSchema,
  MoneyAmountSchema,
  TimestampSchema,
  PageQuerySchema,
  IdInputSchema,
  BoundedReasonSchema,
  paginated,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const SPORTSBOOK_DEBT_STATUSES = ['open', 'cleared', 'written_off'] as const;

export const SportsbookDebtStatusSchema = z.enum(SPORTSBOOK_DEBT_STATUSES);

export type SportsbookDebtStatus = z.infer<typeof SportsbookDebtStatusSchema>;

export const SPORTSBOOK_DEBT_ACTIONS = ['collected', 'written_off'] as const;

export const SportsbookDebtActionSchema = z.enum(SPORTSBOOK_DEBT_ACTIONS);

export type SportsbookDebtAction = z.infer<typeof SportsbookDebtActionSchema>;

export const SPORTSBOOK_HOLD_SOURCE = 'sportsbook';

export const SportsbookDebtSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  currency: CurrencyTickerSchema,
  owed: MoneyAmountSchema,
  collected: MoneyAmountSchema,
  writtenOff: MoneyAmountSchema,
  outstanding: MoneyAmountSchema,
  status: SportsbookDebtStatusSchema,
  holdActive: z.boolean(),
  writtenOffBy: UuidSchema.nullable(),
  writtenOffReason: z.string().nullable(),
  writtenOffAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type SportsbookDebt = z.infer<typeof SportsbookDebtSchema>;

export const ListSportsbookDebtsInputSchema = PageQuerySchema.extend({
  status: SportsbookDebtStatusSchema.optional(),
  userId: UuidSchema.optional(),
});

export type ListSportsbookDebtsInput = z.infer<typeof ListSportsbookDebtsInputSchema>;

export const CollectSportsbookDebtInputSchema = IdInputSchema.extend({
  idempotencyKey: UuidSchema,
});

export type CollectSportsbookDebtInput = z.infer<typeof CollectSportsbookDebtInputSchema>;

export const WriteOffSportsbookDebtInputSchema = IdInputSchema.extend({
  reason: BoundedReasonSchema,
  idempotencyKey: UuidSchema,
});

export type WriteOffSportsbookDebtInput = z.infer<typeof WriteOffSportsbookDebtInputSchema>;

export const debtAdminContract = {
  listDebts: oc
    .route({ method: 'GET', path: '/backoffice/sportsbook/debts' })
    .input(ListSportsbookDebtsInputSchema)
    .output(paginated(SportsbookDebtSchema)),

  collectDebt: oc
    .route({ method: 'POST', path: '/backoffice/sportsbook/debts/{id}/collect' })
    .input(CollectSportsbookDebtInputSchema)
    .output(SportsbookDebtSchema),

  writeOffDebt: oc
    .route({ method: 'POST', path: '/backoffice/sportsbook/debts/{id}/write-off' })
    .input(WriteOffSportsbookDebtInputSchema)
    .output(SportsbookDebtSchema),
};
