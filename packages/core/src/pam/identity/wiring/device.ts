import {
  createCell,
  GEO_IP_ADAPTER,
  IDENTITY_READER,
  MAIL_DISPATCH,
} from '@openora/core/contracts';
import { optionalPort, AUTH_SESSION, DRIZZLE, EVENT_BUS } from '@openora/core/server';
import {
  createAdminSecurityService,
  type AdminSecurityService,
} from '../service/device/admin-security.service.js';
import {
  adminSecurityConfig,
  makeSessionDeps,
  makeTrustedDevices,
  type IdentityContainer,
} from './shared.js';

function makeAdminSecurity(c: IdentityContainer) {
  return createAdminSecurityService({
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
  const adminSecurity = createCell<AdminSecurityService | undefined>(undefined);
  return (c: IdentityContainer) => {
    const existing = adminSecurity.get();
    if (existing) {
      return existing;
    }
    const created = makeAdminSecurity(c);
    adminSecurity.set(created);
    return created;
  };
}
