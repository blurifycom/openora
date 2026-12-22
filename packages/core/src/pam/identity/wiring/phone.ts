import {
  CACHE,
  GEO_CHECK_COMMANDS,
  IDENTITY_OPTIONS,
  IDENTITY_READER,
  PLAYER_PROVISIONING,
  RATE_LIMITER,
  SMS_ADAPTER,
} from '@openora/core/contracts';
import { AUTH_SESSION, DRIZZLE, EVENT_BUS } from '@openora/core/server';
import type { PhoneDeps } from '../service/phone/phone.types.js';
import {
  adminSecurityConfig,
  makeTwoFactorLockout,
  optionalPort,
  type IdentityContainer,
} from './shared.js';

export function makePhoneDeps(c: IdentityContainer): PhoneDeps {
  return {
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    sms: c.get(SMS_ADAPTER),
    limiter: c.get(RATE_LIMITER),
    auth: c.get(AUTH_SESSION).auth,
    cache: c.get(CACHE),
    identityReader: c.get(IDENTITY_READER),
    twoFactorLockout: makeTwoFactorLockout(c),
    trustedDeviceDays: adminSecurityConfig(c).trustedDeviceDays,
    options: optionalPort(c, IDENTITY_OPTIONS),
    playerProvisioning: optionalPort(c, PLAYER_PROVISIONING),
    geoCheck: optionalPort(c, GEO_CHECK_COMMANDS),
  };
}
