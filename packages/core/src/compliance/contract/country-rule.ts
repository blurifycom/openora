import * as z from 'zod';
import { UuidSchema, CountryCodeSchema, TimestampSchema } from '@openora/core/contracts';
import { oc } from '@orpc/contract';

const isBareHttpsOrigin = (value: string) => {
  try {
    return new URL(value).origin === value && value.startsWith('https://');
  } catch {
    return false;
  }
};

export const MirrorUrlSchema = z
  .string()
  .max(253 + 'https://'.length)
  .refine(
    isBareHttpsOrigin,
    'Mirror URL must be an https origin with no path, e.g. https://example.com',
  );

export const CountryEffectiveAccessSchema = z.enum(['blocked', 'redirected', 'open']);

export type CountryEffectiveAccess = z.infer<typeof CountryEffectiveAccessSchema>;

export const CountryRuleSchema = z.object({
  id: UuidSchema,
  countryCode: CountryCodeSchema,
  blacklisted: z.boolean(),
  redirectIp: z.boolean(),
  mirrorUrl: z.string().nullable(),
  effectiveAccess: CountryEffectiveAccessSchema,
  kycRequired: z.boolean(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema.nullable(),
  updatedBy: UuidSchema.nullable(),
});

export type CountryRule = z.infer<typeof CountryRuleSchema>;

export const UpsertCountryRuleInputSchema = CountryRuleSchema.pick({
  countryCode: true,
  blacklisted: true,
  redirectIp: true,
  kycRequired: true,
})
  .extend({
    mirrorUrl: MirrorUrlSchema.nullable().optional(),
    expectedUpdatedAt: TimestampSchema.nullable(),
    confirm: z.boolean().optional(),
  })
  .strict();

export type UpsertCountryRuleInput = z.infer<typeof UpsertCountryRuleInputSchema>;

export const GetBlockedCountriesOutputSchema = z.object({
  countryCodes: z.array(CountryCodeSchema),
});

export type GetBlockedCountriesOutput = z.infer<typeof GetBlockedCountriesOutputSchema>;

export const countryRuleContract = {
  getBlockedCountries: oc
    .route({ method: 'GET', path: '/compliance/blocked-countries' })
    .output(GetBlockedCountriesOutputSchema),

  upsertCountryRule: oc
    .route({ method: 'PUT', path: '/compliance/country-rules' })
    .input(UpsertCountryRuleInputSchema)
    .output(CountryRuleSchema),

  listCountryRules: oc
    .route({ method: 'GET', path: '/compliance/country-rules' })
    .output(z.array(CountryRuleSchema)),
};
