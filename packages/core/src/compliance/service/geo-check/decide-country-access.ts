import { eq } from 'drizzle-orm';
import { ADDRESS_BLOCKED_REASON, normalizeCountryCode } from '@openora/core/contracts';
import { countryRule } from '../../schema/index.js';
import { deniesAccess, mirrorTargetOf } from '../country-rule/denies-access.js';
import { type GeoDeps, geoLogger } from '../shared/geo-deps.js';

export async function decideCountryAccess(
  deps: GeoDeps,
  ipAddress: string | null,
): Promise<
  | {
      allowed: true;
      countryCode: string | null;
      reason: null;
      redirectUrl: string | null;
      isBlacklistAdmittedByMirror: boolean;
    }
  | {
      allowed: false;
      countryCode: string | null;
      reason: string;
      redirectUrl: null;
      isBlacklistAdmittedByMirror: false;
    }
> {
  const open = (countryCode: string | null) =>
    ({
      allowed: true,
      countryCode,
      reason: null,
      redirectUrl: null,
      isBlacklistAdmittedByMirror: false,
    }) as const;

  if (ipAddress && (await deps.addressBlocklist?.isBlocked(ipAddress))) {
    return {
      allowed: false,
      countryCode: await resolveCountryForBlockedAddress(deps, ipAddress),
      reason: ADDRESS_BLOCKED_REASON,
      redirectUrl: null,
      isBlacklistAdmittedByMirror: false,
    };
  }

  if (!deps.geoIp) {
    return open(null);
  }

  const countryCode = normalizeCountryCode(
    ipAddress ? (await deps.geoIp.lookup(ipAddress)).countryCode : null,
  );

  if (!countryCode) {
    const [blacklistedRule] = await deps.drizzle.db
      .select({ countryCode: countryRule.countryCode })
      .from(countryRule)
      .where(eq(countryRule.action, 'block'))
      .limit(1);
    return blacklistedRule || deps.igaming?.blockedCountries.length
      ? {
          allowed: false,
          countryCode: null,
          reason: 'Geolocation could not be determined',
          redirectUrl: null,
          isBlacklistAdmittedByMirror: false,
        }
      : open(null);
  }

  const blocked = {
    allowed: false,
    countryCode,
    reason: `Country ${countryCode} is blocked`,
    redirectUrl: null,
    isBlacklistAdmittedByMirror: false,
  } as const;

  if (deps.igaming?.blockedCountries.includes(countryCode)) {
    return blocked;
  }

  const [rule] = await deps.drizzle.db
    .select({
      action: countryRule.action,
      redirectIp: countryRule.redirectIp,
      mirrorUrl: countryRule.mirrorUrl,
    })
    .from(countryRule)
    .where(eq(countryRule.countryCode, countryCode));

  if (!rule) {
    return open(countryCode);
  }
  const settings = { ...rule, blacklisted: rule.action === 'block' };
  if (deniesAccess(settings)) {
    return blocked;
  }

  return {
    ...open(countryCode),
    redirectUrl: mirrorTargetOf(rule),
    isBlacklistAdmittedByMirror: settings.blacklisted,
  };
}

async function resolveCountryForBlockedAddress(deps: GeoDeps, ipAddress: string) {
  if (!deps.geoIp) {
    return null;
  }
  try {
    return normalizeCountryCode((await deps.geoIp.lookup(ipAddress)).countryCode);
  } catch (err) {
    geoLogger.warn({ err }, 'compliance: country lookup failed for a blocked address');
    return null;
  }
}
