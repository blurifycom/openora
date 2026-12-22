import { eq } from 'drizzle-orm';
import { normalizeCountryCode } from '@openora/core/contracts';
import { countryRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { getGlobalKycConfig } from './get-global-kyc-config.js';

export async function resolveKycRequirement(
  deps: GeoDeps,
  countryCode: string | null,
): Promise<{
  required: boolean;
  reason: 'global_disabled' | 'country_exempt' | 'required' | 'country_unknown';
}> {
  const global = await getGlobalKycConfig(deps);
  if (!global.enabled) {
    return { required: false, reason: 'global_disabled' };
  }

  const normalized = normalizeCountryCode(countryCode);
  if (!normalized) {
    return { required: true, reason: 'country_unknown' };
  }

  const [rule] = await deps.drizzle.db
    .select({ kycRequired: countryRule.kycRequired })
    .from(countryRule)
    .where(eq(countryRule.countryCode, normalized));

  if (rule && !rule.kycRequired) {
    return { required: false, reason: 'country_exempt' };
  }
  return { required: true, reason: 'required' };
}
