import { IDENTITY_READER, MAIL_DISPATCH, RATE_LIMITER } from '@openora/core/contracts';
import { AUTH_SESSION, DRIZZLE, EVENT_BUS } from '@openora/core/server';
import { MIN_WITHDRAWAL_PIN_SECRET_LENGTH } from '../service/security/hash-withdrawal-pin.js';
import { createWithdrawalPinService } from '../service/security/withdrawal-pin.service.js';
import { adminSecurityConfig, makeTwoFactorLockout, type IdentityContainer } from './shared.js';

export function readWithdrawalPinSecret() {
  const secret = process.env['WITHDRAWAL_PIN_HMAC_SECRET'] ?? '';
  if (secret.length < MIN_WITHDRAWAL_PIN_SECRET_LENGTH) {
    throw new Error(
      `identity: WITHDRAWAL_PIN_HMAC_SECRET must be at least ${MIN_WITHDRAWAL_PIN_SECRET_LENGTH} characters - the withdrawal PIN is hashed with it`,
    );
  }
  return secret;
}

export function makeWithdrawalPin(c: IdentityContainer, hmacSecret: string) {
  return createWithdrawalPinService({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    limiter: c.get(RATE_LIMITER),
    auth: c.get(AUTH_SESSION).auth,
    identityReader: c.get(IDENTITY_READER),
    twoFactorLockout: makeTwoFactorLockout(c),
    mailDispatch: c.get(MAIL_DISPATCH),
    hmacSecret,
    trustedDeviceDays: adminSecurityConfig(c).trustedDeviceDays,
  });
}
