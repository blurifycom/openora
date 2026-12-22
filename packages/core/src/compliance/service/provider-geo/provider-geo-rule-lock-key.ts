import type { UpsertProviderGeoRulesInput } from '../../contract/index.js';

export function providerGeoRuleLockKey(
  providerId: UpsertProviderGeoRulesInput['providerId'],
  countryCode: UpsertProviderGeoRulesInput['countryCodes'][number],
): string {
  return `provider-geo-rule:${providerId}:${countryCode}`;
}
