import { GEO_IP_ADAPTER, IDENTITY_READER, MAIL_DISPATCH } from '@openora/core/contracts';
import { AUTH_SESSION, DRIZZLE, EVENT_BUS } from '@openora/core/server';
import { AdminSecurityService } from '../service/device/admin-security.service.js';
import {
  adminSecurityConfig,
  makeSessionDeps,
  makeTrustedDevices,
  optionalPort,
  type IdentityContainer,
} from './shared.js';

function makeAdminSecurity(c: IdentityContainer) {
  return new AdminSecurityService({
    drizzle: c.get(DRIZZLE),
    auth: c.get(AUTH_SESSION).auth,
    events: c.get(EVENT_BUS),
    sessions: makeSessionDeps(c),
    trustedDevices: makeTrustedDevices(c),
    identityReader: c.get(IDENTITY_READER),
    config: adminSecurityConfig(c),
    geoIp: optionalPort(c, GEO_IP_ADAPTER),
    mailDispatch: c.get(MAIL_DISPATCH),
  });
}

export function wireAdminSecurity() {
  let adminSecurity: AdminSecurityService | undefined;
  return (c: IdentityContainer) => (adminSecurity ??= makeAdminSecurity(c));
}
