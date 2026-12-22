import {
  ACCOUNT_READER,
  ADMIN_SECURITY_POLICY,
  AVATAR_POLICY,
  ADMIN_USER_DIRECTORY,
  IDENTITY_READER,
  KYC_ADAPTER,
  LOGIN_ENFORCEMENT,
  PLAY_ELIGIBILITY,
  PLAY_ELIGIBILITY_PROJECTION,
  PLAY_ELIGIBILITY_SOURCE,
  MAIL_DISPATCH,
  MAIL_RECIPIENT_DIRECTORY,
  MCP_TOKEN_REVOCATION,
  FRESH_REAUTHENTICATION,
  GEO_CHECK_COMMANDS,
  PLAYER_PROVISIONING,
  SESSION_COMMANDS,
  SESSION_IDLE_POLICY,
  SESSION_LIMIT_CLOCK,
  TWO_FACTOR_SETUP_POLICY,
  WITHDRAWAL_SECURITY,
  USER_COMMANDS,
  SMS_ADAPTER,
} from '@openora/core/contracts';
import {
  ADMIN_GUARD,
  DRIZZLE,
  AUTH_SESSION,
  LOCAL_SESSION_RESOLVER,
  parseInternalCallers,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import { createMockKycAdapter } from './adapters/mock/mock-kyc-adapter.js';
import { createMockSmsAdapter } from './adapters/mock/mock-sms-adapter.js';
import { createDrizzleMailRecipientDirectory } from './admin-user-directory.js';
import { createIdentityReaderService } from './adapters/identity-reader.service.js';
import { createInternalAccountsRouter } from './router/internal-accounts.router.js';
import { createInternalSessionRouter } from './router/internal-sessions.router.js';
import { createIdentityRouter } from './router/index.js';
import { identityLogger } from './service/shared/identity-logger.js';
import { createFreshReauthenticationService } from './service/two-factor/fresh-reauthentication.service.js';
import { createPlayEligibilityService } from './service/eligibility/play-eligibility.service.js';
import { createTwoFactorSetupPolicyService } from './service/two-factor/two-factor-setup-policy.service.js';
import { wireAdminSecurity } from './wiring/device.js';
import { wirePlayEligibility } from './wiring/eligibility.js';
import {
  makeAccountReader,
  makeAdminUserDirectory,
  makeIdentityDeps,
  makeLoginEnforcement,
  makeUserCommands,
} from './wiring/identity.js';
import { makePhoneDeps } from './wiring/phone.js';
import { makeWithdrawalPin, readWithdrawalPinSecret } from './wiring/security.js';
import { makeSessionCommands, makeSessionIdlePolicy, wireSessionEvents } from './wiring/session.js';
import { makeTwoFactorLockout, type IdentityContainer } from './wiring/shared.js';

function reportUnsafeAuthSurface(message: string): void {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(message);
  }
  identityLogger.warn(message);
}

function assertAuthSurfaceGuards(c: IdentityContainer): void {
  if (!c.has(GEO_CHECK_COMMANDS)) {
    reportUnsafeAuthSurface(
      'identity mounts its sign-in, phone-login and 2FA routes but GEO_CHECK_COMMANDS is unbound, so the country gate is a silent no-op on registration and sign-in and writes no access-blocked audit row. Load the compliance module in this process, or place identity on another service so this one loads it without routes.',
    );
  }
}

export default {
  id: 'identity',
  dependsOn: ['audit'],
  requiresPorts: [MAIL_DISPATCH],
  optionalPorts: [
    { port: PLAYER_PROVISIONING, without: 'registration is refused' },
    { port: AVATAR_POLICY, without: 'any avatar on an allowed host or prefix is saved' },
  ],
  controlPorts: [
    {
      port: GEO_CHECK_COMMANDS,
      without: 'registration and sign-in skip the country check',
      boundBy: 'compliance',
      routesOnly: true,
    },
    {
      port: MCP_TOKEN_REVOCATION,
      without: "ending an admin's sessions leaves their MCP tokens valid",
      boundBy: 'iam',
    },
    {
      port: PLAY_ELIGIBILITY_PROJECTION,
      without: 'a restriction reaches the ledger only when its outbox event is delivered',
      boundBy: 'wallet',
      routesOnly: true,
    },
    {
      port: SESSION_LIMIT_CLOCK,
      without: 'a sign-out reaches the session limit gate only on the next heal',
      boundBy: 'compliance',
      routesOnly: true,
    },
  ],
  register(ctx) {
    const resolveAdminSecurity = wireAdminSecurity();
    const eligibility = wirePlayEligibility(ctx);
    const sessionEvents = wireSessionEvents(ctx);
    const withdrawalPinHmacSecret = readWithdrawalPinSecret();

    ctx.provide(KYC_ADAPTER, () => createMockKycAdapter());
    ctx.provide(SMS_ADAPTER, () => createMockSmsAdapter());
    ctx.provide(ADMIN_USER_DIRECTORY, makeAdminUserDirectory);
    ctx.provide(MAIL_RECIPIENT_DIRECTORY, (c) =>
      createDrizzleMailRecipientDirectory({ drizzle: c.get(DRIZZLE) }),
    );
    ctx.provide(IDENTITY_READER, (c) => createIdentityReaderService({ drizzle: c.get(DRIZZLE) }));
    ctx.provide(ACCOUNT_READER, makeAccountReader);
    const accountReaderCallerNames = parseInternalCallers(process.env['ACCOUNT_READER_CALLERS']);
    const sessionResolverCallerNames = parseInternalCallers(
      process.env['SESSION_RESOLVER_CALLERS'],
    );
    ctx.routers.addInternal('identity', (c) => ({
      ...createInternalAccountsRouter(makeAccountReader(c), accountReaderCallerNames),
      ...createInternalSessionRouter(
        c.get(LOCAL_SESSION_RESOLVER),
        resolveAdminSecurity(c),
        sessionResolverCallerNames,
      ),
    }));
    ctx.provide(LOGIN_ENFORCEMENT, makeLoginEnforcement);
    ctx.provide(SESSION_IDLE_POLICY, makeSessionIdlePolicy);
    ctx.provide(PLAY_ELIGIBILITY, (c) => createPlayEligibilityService(c.get(DRIZZLE)));
    ctx.provideSealed(PLAY_ELIGIBILITY_SOURCE, eligibility.source);
    ctx.provide(FRESH_REAUTHENTICATION, (c) =>
      createFreshReauthenticationService({
        drizzle: c.get(DRIZZLE),
        auth: c.get(AUTH_SESSION).auth,
        twoFactorLockout: makeTwoFactorLockout(c),
      }),
    );
    ctx.provide(WITHDRAWAL_SECURITY, (c) => makeWithdrawalPin(c, withdrawalPinHmacSecret));
    ctx.provide(TWO_FACTOR_SETUP_POLICY, (c) =>
      createTwoFactorSetupPolicyService({ drizzle: c.get(DRIZZLE) }),
    );
    ctx.provide(ADMIN_SECURITY_POLICY, resolveAdminSecurity);
    ctx.provide(USER_COMMANDS, makeUserCommands);
    ctx.provide(SESSION_COMMANDS, makeSessionCommands);
    ctx.routers.add('identity', (c, options) => {
      if (options?.mounted !== false) {
        assertAuthSurfaceGuards(c);
        sessionEvents.mountPresence(c);
        eligibility.mount(c);
      }
      const realtime = sessionEvents.bindRealtime(c);
      return createIdentityRouter(
        {
          identity: makeIdentityDeps(c),
          phone: makePhoneDeps(c),
          realtime,
          adminSecurity: resolveAdminSecurity(c),
          withdrawalPin: makeWithdrawalPin(c, withdrawalPinHmacSecret),
        },
        c.get(ADMIN_GUARD),
      );
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
