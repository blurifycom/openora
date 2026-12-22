import * as z from 'zod';
import { CurrencyTickerInputSchema, UuidSchema } from '@openora/core/contracts';
import { withLimitConsistencyRefinements, LimitSchema, LimitViewSchema } from './rg-limit.js';
import { oc } from '@orpc/contract';

export const UpsertLimitInputSchema = withLimitConsistencyRefinements(
  LimitSchema.pick({
    type: true,
    amount: true,
    minutes: true,
    currency: true,
    period: true,
  }).extend({ currency: CurrencyTickerInputSchema.nullable() }),
);

export type UpsertLimitInput = z.infer<typeof UpsertLimitInputSchema>;

const PendingChangeTargetSchema = z.object({ id: UuidSchema });

const DeleteLimitInputSchema = LimitSchema.pick({ id: true });

export const rgLimitChangeContract = {
  upsertLimit: oc
    .route({ method: 'PUT', path: '/compliance/limits' })
    .input(UpsertLimitInputSchema)
    .output(LimitViewSchema),

  deleteLimit: oc
    .route({ method: 'DELETE', path: '/compliance/limits/{id}' })
    .input(DeleteLimitInputSchema)
    .output(LimitViewSchema),

  confirmPendingLimitChange: oc
    .route({ method: 'POST', path: '/compliance/limits/{id}/pending/confirm' })
    .input(PendingChangeTargetSchema)
    .output(LimitViewSchema.nullable()),

  cancelPendingLimitChange: oc
    .route({ method: 'DELETE', path: '/compliance/limits/{id}/pending' })
    .input(PendingChangeTargetSchema)
    .output(LimitViewSchema),
};
