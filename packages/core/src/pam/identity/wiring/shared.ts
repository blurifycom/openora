import {
  AdminSecurityConfigSchema,
  IDENTITY_READER,
  MCP_TOKEN_REVOCATION,
  PLATFORM_CONFIG,
  SESSION_LIMIT_CLOCK,
} from '@openora/core/contracts';
import {
  DRIZZLE,
  EVENT_BUS,
  type CoreTokenCatalog,
  type TypedContainer,
} from '@openora/core/server';

export type IdentityContainer = TypedContainer<CoreTokenCatalog>;

export function optionalPort<T extends CoreTokenCatalog[keyof CoreTokenCatalog]>(
  c: IdentityContainer,
  token: T,
) {
  return c.has(token) ? c.get(token) : undefined;
}

export function adminSecurityConfig(c: IdentityContainer) {
  return optionalPort(c, PLATFORM_CONFIG)?.adminSecurity ?? AdminSecurityConfigSchema.parse({});
}

export function makeSessionDeps(c: IdentityContainer) {
  return {
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    identityReader: c.get(IDENTITY_READER),
    mcpTokens: optionalPort(c, MCP_TOKEN_REVOCATION),
    sessionLimitClock: optionalPort(c, SESSION_LIMIT_CLOCK),
  };
}

export function makeTrustedDevices(c: IdentityContainer) {
  return {
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    identityReader: c.get(IDENTITY_READER),
    trustedDeviceDays: adminSecurityConfig(c).trustedDeviceDays,
  };
}

export function makeTwoFactorLockout(c: IdentityContainer) {
  return {
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    identityReader: c.get(IDENTITY_READER),
    config: adminSecurityConfig(c).twoFactorLockout,
  };
}
