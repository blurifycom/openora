import * as z from 'zod';
import {
  DateRangeSchema,
  SportsbookPromotionTypeSchema,
  CurrencyTickerSchema,
  MoneyAmountSchema,
} from '@openora/core/contracts';
import { SportsbookPromotionFunderSchema } from './config.js';
import { oc } from '@orpc/contract';

export const SportsbookPromotionReportInputSchema = DateRangeSchema;

export type SportsbookPromotionReportInput = z.infer<typeof SportsbookPromotionReportInputSchema>;

export const SportsbookPromotionReportRowSchema = z.object({
  type: SportsbookPromotionTypeSchema,
  funder: SportsbookPromotionFunderSchema,
  currency: CurrencyTickerSchema,
  bets: z.int().nonnegative(),
  promotionPaid: MoneyAmountSchema,
  promotionReversed: MoneyAmountSchema,
});

export type SportsbookPromotionReportRow = z.infer<typeof SportsbookPromotionReportRowSchema>;

export const reportAdminContract = {
  promotionReport: oc
    .route({ method: 'GET', path: '/backoffice/sportsbook/promotions/report' })
    .input(SportsbookPromotionReportInputSchema)
    .output(z.array(SportsbookPromotionReportRowSchema)),
};
