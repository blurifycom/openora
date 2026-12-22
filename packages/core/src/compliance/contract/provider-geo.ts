import * as z from 'zod';
import {
  UuidSchema,
  CountryCodeSchema,
  NonEmptyReasonSchema,
  TimestampSchema,
  PageQuerySchema,
  paginated,
} from '@openora/core/contracts';
import { GeoRuleCountryCodesSchema } from './shared.js';
import { oc } from '@orpc/contract';

export const ProviderGeoRuleSchema = z.object({
  id: UuidSchema,
  providerId: UuidSchema,
  countryCode: CountryCodeSchema,
  reason: NonEmptyReasonSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ProviderGeoRule = z.infer<typeof ProviderGeoRuleSchema>;

export const UpsertProviderGeoRulesInputSchema = ProviderGeoRuleSchema.pick({
  providerId: true,
  reason: true,
}).extend({ countryCodes: GeoRuleCountryCodesSchema });

export type UpsertProviderGeoRulesInput = z.infer<typeof UpsertProviderGeoRulesInputSchema>;

export const DeleteProviderGeoRulesInputSchema = ProviderGeoRuleSchema.pick({
  providerId: true,
  reason: true,
}).extend({ countryCodes: GeoRuleCountryCodesSchema });

export type DeleteProviderGeoRulesInput = z.infer<typeof DeleteProviderGeoRulesInputSchema>;

export const ListProviderGeoRulesInputSchema = PageQuerySchema.extend({
  providerIds: z.array(UuidSchema).min(1).max(100).optional(),
});

export type ListProviderGeoRulesInput = z.infer<typeof ListProviderGeoRulesInputSchema>;

export const providerGeoContract = {
  upsertProviderGeoRules: oc
    .route({ method: 'PUT', path: '/compliance/provider-geo-rules/{providerId}' })
    .input(UpsertProviderGeoRulesInputSchema)
    .output(z.array(ProviderGeoRuleSchema)),

  deleteProviderGeoRules: oc
    .route({ method: 'DELETE', path: '/compliance/provider-geo-rules/{providerId}' })
    .input(DeleteProviderGeoRulesInputSchema)
    .output(z.array(ProviderGeoRuleSchema)),

  listProviderGeoRules: oc
    .route({ method: 'GET', path: '/compliance/provider-geo-rules' })
    .input(ListProviderGeoRulesInputSchema)
    .output(paginated(ProviderGeoRuleSchema)),
};
