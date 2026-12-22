import * as z from 'zod';
import {
  UuidSchema,
  CountryCodeSchema,
  GeoRuleActionSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';
import { CountryEffectiveAccessSchema } from './country-rule.js';

export const GeoRuleSchema = z.object({
  id: UuidSchema,
  countryCode: CountryCodeSchema,
  action: GeoRuleActionSchema,
  createdAt: TimestampSchema,
});

export type GeoRule = z.infer<typeof GeoRuleSchema>;

export const AddGeoRuleInputSchema = GeoRuleSchema.pick({ countryCode: true, action: true })
  .extend({ confirm: z.literal(true).optional() })
  .strict();

export type AddGeoRuleInput = z.infer<typeof AddGeoRuleInputSchema>;

const GeoCheckOutputSchema = z.object({
  allowed: z.boolean(),
  countryCode: CountryCodeSchema.nullable(),
  reason: z.string().nullable(),
  redirectUrl: z.string().nullable(),
});

export const geoCheckContract = {
  geoCheck: oc.route({ method: 'GET', path: '/compliance/geo-check' }).output(GeoCheckOutputSchema),

  addGeoRule: oc
    .route({ method: 'POST', path: '/compliance/geo-rules' })
    .input(AddGeoRuleInputSchema)
    .output(GeoRuleSchema),

  listGeoRules: oc
    .route({ method: 'GET', path: '/compliance/geo-rules' })
    .output(z.array(GeoRuleSchema.extend({ effectiveAccess: CountryEffectiveAccessSchema }))),
};
