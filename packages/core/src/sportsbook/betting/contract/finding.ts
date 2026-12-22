import * as z from 'zod';
import {
  UuidSchema,
  SportsbookProviderNameSchema,
  CurrencyTickerSchema,
  TimestampSchema,
  PageQuerySchema,
  IdInputSchema,
  NonEmptyReasonSchema,
  queue,
  paginated,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const SPORTSBOOK_FINDING_KINDS = [
  'fingerprint_mismatch',
  'payout_above_potential',
  'invalid_amount',
  'debt_recorded',
  'reserve_unresolved',
  'settlement_overdue',
  'provider_mismatch',
  'promotion_payout_unusual',
] as const;

export const SportsbookFindingKindSchema = z.enum(SPORTSBOOK_FINDING_KINDS);

export type SportsbookFindingKind = z.infer<typeof SportsbookFindingKindSchema>;

export const SPORTSBOOK_FINDING_STATUSES = ['open', 'resolved'] as const;

export const SportsbookFindingStatusSchema = z.enum(SPORTSBOOK_FINDING_STATUSES);

export type SportsbookFindingStatus = z.infer<typeof SportsbookFindingStatusSchema>;

export const SportsbookFindingSchema = z.object({
  id: UuidSchema,
  kind: SportsbookFindingKindSchema,
  provider: SportsbookProviderNameSchema.nullable(),
  betId: UuidSchema.nullable(),
  userId: UuidSchema.nullable(),
  currency: CurrencyTickerSchema.nullable(),
  detail: z.record(z.string(), z.unknown()),
  status: SportsbookFindingStatusSchema,
  resolvedBy: UuidSchema.nullable(),
  resolvedAt: TimestampSchema.nullable(),
  resolutionNote: z.string().nullable(),
  createdAt: TimestampSchema,
});

export type SportsbookFinding = z.infer<typeof SportsbookFindingSchema>;

export const ListSportsbookFindingsInputSchema = PageQuerySchema.extend({
  status: SportsbookFindingStatusSchema.optional(),
  kind: SportsbookFindingKindSchema.optional(),
  userId: UuidSchema.optional(),
});

export type ListSportsbookFindingsInput = z.infer<typeof ListSportsbookFindingsInputSchema>;

export const ResolveSportsbookFindingInputSchema = IdInputSchema.extend({
  note: NonEmptyReasonSchema.max(1000),
});

export type ResolveSportsbookFindingInput = z.infer<typeof ResolveSportsbookFindingInputSchema>;

export const SPORTSBOOK_RECONCILE_QUEUE = queue('sportsbook.reconcile');

export const SportsbookReconcileJobSchema = z.object({});

export const SPORTSBOOK_RECONCILE_CRON = '*/5 * * * *';

export const SPORTSBOOK_RECONCILE_BATCH = 200;

export const SPORTSBOOK_RECONCILE_MAX_ATTEMPTS = 3;

export const findingAdminContract = {
  listFindings: oc
    .route({ method: 'GET', path: '/backoffice/sportsbook/findings' })
    .input(ListSportsbookFindingsInputSchema)
    .output(paginated(SportsbookFindingSchema)),

  resolveFinding: oc
    .route({ method: 'POST', path: '/backoffice/sportsbook/findings/{id}/resolve' })
    .input(ResolveSportsbookFindingInputSchema)
    .output(SportsbookFindingSchema),
};
