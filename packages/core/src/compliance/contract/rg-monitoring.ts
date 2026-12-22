import * as z from 'zod';
import {
  MoneyAmountSchema,
  LimitPeriodSchema,
  CurrencyTickerSchema,
  ExclusionKindSchema,
  UuidSchema,
  RgFlagTypeSchema,
  RgFlagStatusSchema,
  TimestampSchema,
  PageQuerySchema,
  LimitTypeSchema,
  SortOrderSchema,
  paginated,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const LimitThresholdDetailSchema = z.object({
  actual: MoneyAmountSchema,
  limit: MoneyAmountSchema,
  period: LimitPeriodSchema,
  pct: z.number(),
  currency: CurrencyTickerSchema.optional(),
});

export type LimitThresholdDetail = z.infer<typeof LimitThresholdDetailSchema>;

export const SessionTimeDetailSchema = z.object({
  sessionMinutes: z.number(),
  limitMinutes: z.number(),
  pct: z.number(),
});

export const SelfExcludedLoginDetailSchema = z.object({
  trigger: z.string(),
  kind: ExclusionKindSchema.nullable(),
});

export const RgFlagDetailSchema = z.union([
  LimitThresholdDetailSchema,
  SessionTimeDetailSchema,
  SelfExcludedLoginDetailSchema,
]);

export type RgFlagDetail = z.infer<typeof RgFlagDetailSchema>;

export const RgFlagListItemSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  username: z.string().nullable(),
  email: z.string().nullable(),
  flagType: RgFlagTypeSchema,
  limitType: z.string().nullable(),
  detail: RgFlagDetailSchema.or(z.record(z.string(), z.unknown())),
  status: RgFlagStatusSchema,
  flaggedAt: TimestampSchema,
  clearedAt: TimestampSchema.nullable(),
});

export type RgFlagListItem = z.infer<typeof RgFlagListItemSchema>;

export const RG_FLAG_SORT_BY_VALUES = [
  'flaggedAt',
  'limitType',
  'flagType',
  'status',
  'clearedAt',
  'userId',
] as const;

export const RgFlagSortBySchema = z.enum(RG_FLAG_SORT_BY_VALUES).default('flaggedAt');

export type RgFlagSortBy = z.infer<typeof RgFlagSortBySchema>;

export const ListRgFlagsInputSchema = PageQuerySchema.extend({
  flagType: RgFlagTypeSchema.optional(),
  limitType: LimitTypeSchema.optional(),
  status: RgFlagStatusSchema.optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  sortBy: RgFlagSortBySchema.optional(),
  sortOrder: SortOrderSchema.default('desc').optional(),
});

export type ListRgFlagsInput = z.infer<typeof ListRgFlagsInputSchema>;

export const rgMonitoringContract = {
  listRgFlags: oc
    .route({ method: 'GET', path: '/compliance/rg-flags' })
    .input(ListRgFlagsInputSchema)
    .output(paginated(RgFlagListItemSchema)),
};
