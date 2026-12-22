import { countryRuleContract } from './country-rule.js';
import { gameGeoContract } from './game-geo.js';
import { geoCheckContract } from './geo-check.js';
import { kycContract } from './kyc.js';
import { kycConfigContract } from './kyc-config.js';
import { kycStaffContract } from './kyc-staff.js';
import { providerGeoContract } from './provider-geo.js';
import { rgExclusionContract } from './rg-exclusion.js';
import { rgLimitContract } from './rg-limit.js';
import { rgLimitChangeContract } from './rg-limit-change.js';
import { rgMonitoringContract } from './rg-monitoring.js';
import { rgSelfServiceContract } from './rg-self-service.js';

export * from './agent-tools.js';
export {
  KYC_DOCUMENT_TYPES,
  KYC_TRIGGERED_BY,
  KycDocumentTypeSchema,
  KycTriggeredBySchema,
} from './shared.js';
export * from './rg-limit.js';
export { UpsertLimitInputSchema, type UpsertLimitInput } from './rg-limit-change.js';
export * from './rg-exclusion.js';
export * from './rg-self-service.js';
export * from './rg-monitoring.js';
export * from './kyc-config.js';
export * from './kyc.js';
export * from './kyc-staff.js';
export * from './country-rule.js';
export {
  GeoRuleSchema,
  type GeoRule,
  AddGeoRuleInputSchema,
  type AddGeoRuleInput,
} from './geo-check.js';
export * from './game-geo.js';
export * from './provider-geo.js';

export const complianceContract = {
  ...countryRuleContract,
  ...gameGeoContract,
  ...geoCheckContract,
  ...kycContract,
  ...kycConfigContract,
  ...kycStaffContract,
  ...providerGeoContract,
  ...rgExclusionContract,
  ...rgLimitContract,
  ...rgLimitChangeContract,
  ...rgMonitoringContract,
  ...rgSelfServiceContract,
};
