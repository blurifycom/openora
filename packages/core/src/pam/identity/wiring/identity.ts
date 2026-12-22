import {
  AUDIT_WRITER,
  AVATAR_POLICY,
  CACHE,
  GEO_CHECK_COMMANDS,
  IDENTITY_OPTIONS,
  IDENTITY_READER,
  IGAMING_CONFIG,
  MAIL_DISPATCH,
  MCP_TOKEN_REVOCATION,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY,
  PLAYER_PROVISIONING,
  RATE_LIMITER,
  SMS_ADAPTER,
} from '@openora/core/contracts';
import { DRIZZLE, EVENT_BUS, resolveSocialAuthConfig } from '@openora/core/server';
import { DrizzleAccountReader } from '../adapters/account-reader.service.js';
import { DrizzleAdminUserDirectory } from '../admin-user-directory.js';
import { LoginEnforcementService } from '../service/login/login-enforcement.service.js';
import { DrizzleUserCommands } from '../service/registration/drizzle-user-commands.js';
import { createIdentityDeps } from '../service/shared/create-identity-deps.js';
import { TwoFactorDeliveryService } from '../service/two-factor/two-factor-delivery.service.js';
import { makePlayEligibilityPublisher } from './eligibility.js';
import {
  makeSessionDeps,
  makeTrustedDevices,
  makeTwoFactorLockout,
  optionalPort,
  type IdentityContainer,
} from './shared.js';

export function makeAdminUserDirectory(c: IdentityContainer) {
  return new DrizzleAdminUserDirectory(
    c.get(DRIZZLE),
    c.get(EVENT_BUS),
    makePlayEligibilityPublisher(c),
    optionalPort(c, MCP_TOKEN_REVOCATION),
  );
}

export function makeAccountReader(c: IdentityContainer) {
  return new DrizzleAccountReader(c.get(DRIZZLE), () => c.get(PLAY_ELIGIBILITY));
}

export function makeLoginEnforcement(c: IdentityContainer) {
  return new LoginEnforcementService(makeSessionDeps(c), makePlayEligibilityPublisher(c));
}

export function makeUserCommands(c: IdentityContainer) {
  return new DrizzleUserCommands(
    c.get(DRIZZLE),
    makePlayEligibilityPublisher(c),
    optionalPort(c, PLATFORM_CONFIG)?.reservedUsernames,
  );
}

export function makeIdentityDeps(c: IdentityContainer) {
  return createIdentityDeps({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    audit: c.get(AUDIT_WRITER),
    identityReader: c.get(IDENTITY_READER),
    mailDispatch: c.get(MAIL_DISPATCH),
    options: optionalPort(c, IDENTITY_OPTIONS),
    limiter: c.get(RATE_LIMITER),
    platformConfig: optionalPort(c, PLATFORM_CONFIG),
    avatarPolicy: optionalPort(c, AVATAR_POLICY),
    geoCheck: optionalPort(c, GEO_CHECK_COMMANDS),
    playerProvisioning: optionalPort(c, PLAYER_PROVISIONING),
    cache: c.get(CACHE),
    trustedDevices: makeTrustedDevices(c),
    twoFactorLockout: makeTwoFactorLockout(c),
    twoFactorDelivery: new TwoFactorDeliveryService({
      drizzle: c.get(DRIZZLE),
      mailDispatch: c.get(MAIL_DISPATCH),
      sms: c.get(SMS_ADAPTER),
    }),
    twoFactorIssuer: optionalPort(c, IGAMING_CONFIG)?.branding.name,
    sessions: makeSessionDeps(c),
    playEligibility: makePlayEligibilityPublisher(c),
    social: resolveSocialAuthConfig(),
  });
}
