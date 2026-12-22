import { randomInt, randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { call } from '@orpc/server';
import { RPCHandler } from '@orpc/server/fetch';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import profilePlugin from '@openora/core/pam/plugins/profile';
import { player as playerTable } from '@openora/core/pam/schema/profile';
import { auditOutboxWriter } from '@openora/core/audit/server';
import {
  AdminSecurityConfigSchema,
  AUDIT_WRITER,
  EXCHANGE_RATE_READER,
  PLATFORM_CONFIG,
  PLAYER_PROVISIONING,
  RATE_LIMITER,
  USER_COMMANDS,
  WALLET_READER,
  definePlatformConfig,
  LoginInputSchema,
  RegisterInputSchema,
  type MailDispatchPort,
  type MailToAddressInput,
  type MailToUserInput,
  type MailTemplate,
  type SmsAdapter,
} from '@openora/core/contracts';
import {
  createAdminGuard,
  createContainer,
  DRIZZLE,
  createModuleRegistry,
  type CoreTokenCatalog,
  createEventBus,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  createRedisCache,
  createRedisPubSubRealtimeTransport,
  createRedisRateLimiter,
  createRedisStreamsBroker,
  createSessionResolver,
} from '@openora/core/server';
import {
  createTestDb,
  createTestRedis,
  type TestDb,
  type TestRedis,
} from '../../../testing/real-infra.js';
import { seedPlayerWithUser, seedUser, uniqueUsername } from '../../../testing/seed-player.js';
import { createIdentityReaderService } from '../adapters/identity-reader.service.js';
import { createIdentityRouter } from '../router/index.js';
import { dispatchOtpMail } from '../service/email/dispatch-otp-mail.js';
import { createAdminSecurityService } from '../service/device/admin-security.service.js';

import { createWithdrawalPinService } from '../service/security/withdrawal-pin.service.js';
import { account, session, smsOtpSession, twoFactor, user, verification } from '../schema/index.js';
import { createDrizzleUserCommands } from '../service/registration/drizzle-user-commands.js';
import { createLoginEnforcementService } from '../service/login/login-enforcement.service.js';
import { requestPhoneLoginOtp } from '../service/phone/request-phone-login-otp.js';
import { verifyPhoneLoginOtp } from '../service/phone/verify-phone-login-otp.js';

import { createIdentityDeps } from '../service/shared/create-identity-deps.js';
import { signIn } from '../service/login/sign-in.js';
import { enableTwoFactor } from '../service/two-factor/enable-two-factor.js';
import { verifyTwoFactor } from '../service/two-factor/verify-two-factor.js';
import { requestPasswordReset } from '../service/password/request-password-reset.js';
import { resetPassword } from '../service/password/reset-password.js';
import { registerUser } from '../service/registration/register-user.js';
import { disableTwoFactor } from '../service/two-factor/disable-two-factor.js';
import { unlockUser } from '../service/login/unlock-user.js';
import { requestEmailChange } from '../service/email/request-email-change.js';
import { createPlayEligibilityPublisher } from '../service/eligibility/play-eligibility-publisher.js';
import { createTwoFactorDeliveryService } from '../service/two-factor/two-factor-delivery.service.js';

import { createTwoFactorSetupPolicyService } from '../service/two-factor/two-factor-setup-policy.service.js';
import { getSecurityControls } from '../service/security/get-security-controls.js';

const password = 'a-test-passphrase';
let testDb: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  testDb = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([testDb?.drop(), redis?.quit()]);
});

async function unexpectedRead(): Promise<never> {
  throw new Error('Unexpected balance or rate read');
}

const uniqueIp = () =>
  `2001:db8::${randomUUID().replaceAll('-', '').slice(0, 20).match(/.{4}/g)?.join(':')}`;

async function credentialWorld(registration = false, loginIpLimit?: number) {
  const { drizzle } = testDb;
  const { db } = drizzle;
  const { account: player } = await seedPlayerWithUser(testDb);
  await db.insert(account).values({
    userId: player.id,
    accountId: player.id,
    providerId: 'credential',
    password: await hashPassword(password),
  });
  const events = createEventBus({
    broker: createRedisStreamsBroker(redis.client, { serviceName: randomUUID() }),
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db }),
  });
  const identityReader = createIdentityReaderService({ drizzle });
  const mail: MailTemplate[] = [];
  const toUserMail: MailToUserInput[] = [];
  const toAddressMail: MailToAddressInput[] = [];
  const mailDispatch: MailDispatchPort = {
    async toUser(input) {
      toUserMail.push(input);
      mail.push(input.template);
    },
    async toAddress(input) {
      toAddressMail.push(input);
      mail.push(input.template);
    },
  };
  const audit = auditOutboxWriter(drizzle);
  const limiter = createRedisRateLimiter({ client: redis.client });
  const cache = createRedisCache({ client: redis.client });
  const playEligibility = createPlayEligibilityPublisher({
    drizzle,
    events,
    projection: () => undefined,
  });
  const sessions = { drizzle, events, identityReader };
  const resolver = createSessionResolver(drizzle, {
    schema: { account, session, twoFactor, user, verification },
  });
  const platformConfig = definePlatformConfig(
    registration ? { registration: { termsVersion: '1', requireEmailVerification: true } } : {},
  );
  const container = createContainer<CoreTokenCatalog>();
  container.register(DRIZZLE, () => drizzle);
  container.registerSealed(AUDIT_WRITER, () => audit);
  container.register(USER_COMMANDS, () => createDrizzleUserCommands({ drizzle, playEligibility }));
  container.register(RATE_LIMITER, () => limiter);
  container.register(PLATFORM_CONFIG, () => platformConfig);
  container.register(WALLET_READER, () => ({
    getLifetimeDeposit: unexpectedRead,
    getBalances: unexpectedRead,
    getWithdrawalCountInWindow: unexpectedRead,
    getDepositsByCurrency: unexpectedRead,
    getMoneyByWindow: unexpectedRead,
    hasWallet: unexpectedRead,
    sumProviderTransactions: unexpectedRead,
  }));
  container.register(EXCHANGE_RATE_READER, () => ({
    getRate: unexpectedRead,
    convert: unexpectedRead,
  }));
  profilePlugin.register(createModuleRegistry(container));
  const registrationIp = uniqueIp();
  const requestHeaders = { 'x-real-ip': uniqueIp() };
  const smsCodes: string[] = [];
  const sms: SmsAdapter = {
    async sendOtp({ code }) {
      smsCodes.push(code);
    },
  };
  const config = AdminSecurityConfigSchema.parse({});
  const auth = resolver.auth;
  const twoFactorLockout = {
    drizzle,
    events,
    identityReader,
    config: config.twoFactorLockout,
  };
  const trustedDevices = {
    drizzle,
    events,
    identityReader,
    trustedDeviceDays: config.trustedDeviceDays,
  };
  const identity = createIdentityDeps({
    drizzle,
    events,
    audit,
    sessions,
    trustedDevices,
    twoFactorLockout,
    playerProvisioning: container.get(PLAYER_PROVISIONING),
    platformConfig,
    ...(loginIpLimit === undefined
      ? {}
      : { options: { loginIpRateLimit: { limit: loginIpLimit } } }),
    geoCheck: {
      async checkAccess(ip) {
        return { allowed: ip !== registrationIp, countryCode: 'PL', redirectUrl: null };
      },
    },
    identityReader,
    mailDispatch,
    limiter,
    cache,
    playEligibility,
    twoFactorDelivery: createTwoFactorDeliveryService({
      drizzle,
      mailDispatch,
      sms,
    }),
  });
  const serviceDeps = {
    drizzle,
    events,
    identityReader,
    limiter,
    auth,
    twoFactorLockout,
    mailDispatch,
    trustedDeviceDays: config.trustedDeviceDays,
  };
  const phone = { ...serviceDeps, sms, cache };
  return {
    db,
    events,
    identity,
    player,
    mail,
    mailDispatch,
    toUserMail,
    toAddressMail,
    phone,
    smsCodes,
    registrationIp,
    requestHeaders,
    resolver,
    loginEnforcement: createLoginEnforcementService({ sessions, playEligibility }),
    makeRouter: () => {
      const realtime = createRedisPubSubRealtimeTransport(redis.client, randomUUID());
      return createIdentityRouter(
        {
          identity,
          phone,
          realtime,
          adminSecurity: createAdminSecurityService({
            ...serviceDeps,
            config,
            sessions,
            trustedDevices,
          }),
          withdrawalPin: createWithdrawalPinService({ ...serviceDeps, hmacSecret: randomUUID() }),
        },
        createAdminGuard({ drizzle, sessions: undefined }),
      );
    },
  };
}

async function signInAndEnrolByEmail({
  identity,
  mail,
  player,
  requestHeaders,
}: Pick<
  Awaited<ReturnType<typeof credentialWorld>>,
  'identity' | 'mail' | 'player' | 'requestHeaders'
>) {
  const headers = new Headers();
  await signIn(identity, { email: player.email, password }, requestHeaders, headers);
  const signedIn = { cookie: cookie(headers) };
  await enableTwoFactor(identity, { password, method: 'email' }, signedIn, new Headers());
  const enrolment = mail.at(-1);
  if (enrolment?.key !== 'twoFactorOtp') {
    throw new Error('Missing enrolment code');
  }
  const enrolled = new Headers();
  await verifyTwoFactor(
    identity,
    { code: enrolment.data.otp, method: 'otp', trustDevice: false },
    signedIn,
    enrolled,
  );
  return cookie(enrolled);
}

function cookie(headers: Headers) {
  return headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
}

it('spends one backup code across two independent login challenges', async () => {
  const { db, identity, player, mail, requestHeaders } = await credentialWorld();
  const enrolled = new Headers();
  await signIn(identity, { email: player.email, password }, requestHeaders, enrolled);
  const signedIn = { cookie: cookie(enrolled) };
  const { backupCodes } = await enableTwoFactor(
    identity,
    { password, method: 'email' },
    signedIn,
    new Headers(),
  );
  const enrolment = mail.at(-1);
  if (enrolment?.key !== 'twoFactorOtp') {
    throw new Error('Missing enrolment code');
  }
  await verifyTwoFactor(
    identity,
    { code: enrolment.data.otp, method: 'otp', trustDevice: false },
    signedIn,
    new Headers(),
  );

  const challenge = async () => {
    const headers = new Headers();
    await expect(
      signIn(identity, { email: player.email, password }, requestHeaders, headers),
    ).resolves.toMatchObject({
      twoFactorRedirect: true,
    });
    return { cookie: cookie(headers) };
  };
  const [first, second] = await Promise.all([challenge(), challenge()]);
  const before = await db.select().from(session).where(eq(session.userId, player.id));
  const code = backupCodes[0];
  if (!code) {
    throw new Error('Missing backup code');
  }
  const useCode = (headers: typeof first) =>
    verifyTwoFactor(
      identity,
      { code, method: 'backup_code', trustDevice: false },
      headers,
      new Headers(),
    );

  const results = await Promise.allSettled([useCode(first), useCode(second)]);

  expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(await db.select().from(session).where(eq(session.userId, player.id))).toHaveLength(
    before.length + 1,
  );
  await expect(useCode(await challenge())).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
});

it('consumes a password reset code and revokes every existing session', async () => {
  const { db, identity, player, mail, requestHeaders } = await credentialWorld();
  const { email, id } = player;
  await Promise.all([
    signIn(identity, { email, password }, requestHeaders, new Headers()),
    signIn(identity, { email, password }, requestHeaders, new Headers()),
  ]);
  const sessions = () => db.select().from(session).where(eq(session.userId, id));
  expect(await sessions()).toHaveLength(2);

  await expect(requestPasswordReset(identity, { email })).resolves.toEqual({ success: true });
  const reset = mail.at(-1);
  if (reset?.key !== 'resetPasswordOtp') {
    throw new Error('Missing password reset code');
  }
  const [codeRow] = await db
    .select()
    .from(verification)
    .where(eq(verification.identifier, `forget-password-otp-${email}`));
  expect(codeRow?.expiresAt.getTime()).toBeCloseTo(
    (codeRow?.createdAt.getTime() ?? 0) + 60 * 60_000,
    -3,
  );
  const input = { email, otp: reset.data.otp, newPassword: 'a-different-passphrase' };
  await expect(resetPassword(identity, input)).resolves.toEqual({ success: true });
  expect(await sessions()).toEqual([]);
  await expect(resetPassword(identity, input)).rejects.toMatchObject({
    message: 'Invalid or expired verification code',
  });
  await expect(
    signIn(identity, { email, password: input.newPassword }, requestHeaders, new Headers()),
  ).resolves.toMatchObject({
    user: { id },
  });
});

it.each([60_000, 300_000, 900_000])(
  'persists a %i ms lockout on the fifth failure',
  async (duration) => {
    const { db, identity, player, requestHeaders } = await credentialWorld();
    const email = player.email;
    const tier = [60_000, 300_000, 900_000].indexOf(duration);
    if (tier > 0) {
      const previous = new Date(Date.now() - 60_000);
      await db
        .update(user)
        .set({
          lockoutCount: tier,
          lastLockoutAt: previous,
          lastFailedLoginAt: previous,
          lockoutUntil: previous,
          failedLoginAttempts: 5,
        })
        .where(eq(user.id, player.id));
    }
    const wrong = () =>
      signIn(identity, { email, password: 'wrong-passphrase' }, requestHeaders, new Headers());
    for (let attempt = 0; attempt < 4; attempt++) {
      await expect(wrong()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    await expect(wrong()).rejects.toMatchObject({ data: { code: 'ACCOUNT_LOCKED' } });
    const [row] = await db.select().from(user).where(eq(user.id, player.id));
    expect(row?.failedLoginAttempts).toBe(5);
    expect(row?.lockoutCount).toBe(tier + 1);
    expect((row?.lockoutUntil?.getTime() ?? 0) - (row?.lastLockoutAt?.getTime() ?? 0)).toBe(
      duration,
    );
    await expect(
      signIn(identity, { email, password }, { 'x-real-ip': uniqueIp() }, new Headers()),
    ).rejects.toMatchObject({
      data: { code: 'ACCOUNT_LOCKED' },
    });
  },
);

it('replaces a five-minute phone login code and spends the replacement once', async () => {
  const { db, player, phone: phoneDeps, smsCodes } = await credentialWorld();
  const phone = `+1202${randomInt(2_000_000, 10_000_000)}`;
  const request = { phone, ip: null, userAgent: null };
  await db
    .update(user)
    .set({ phoneNumber: phone, phoneVerified: true })
    .where(eq(user.id, player.id));

  await requestPhoneLoginOtp(phoneDeps, request);
  const readOtp = () => db.select().from(smsOtpSession).where(eq(smsOtpSession.userId, player.id));
  const [first] = await readOtp();
  expect((first?.expiresAt.getTime() ?? 0) - (first?.createdAt.getTime() ?? 0)).toBeCloseTo(
    300_000,
    -3,
  );
  await db
    .update(smsOtpSession)
    .set({ createdAt: new Date(Date.now() - 60_000) })
    .where(eq(smsOtpSession.userId, player.id));
  await requestPhoneLoginOtp(phoneDeps, request);
  const [previousCode, currentCode] = smsCodes;
  if (!previousCode || !currentCode) {
    throw new Error('Missing phone login codes');
  }
  const [replacement] = await readOtp();
  expect(replacement?.createdAt.getTime()).toBeGreaterThan(first?.createdAt.getTime() ?? 0);
  const verify = (code: string) =>
    verifyPhoneLoginOtp(phoneDeps, { ...request, code }, new Headers());
  expect(replacement?.failedAttempts).toBe(0);
  if (previousCode !== currentCode) {
    await expect(verify(previousCode)).rejects.toMatchObject({ data: { reason: 'wrong_code' } });
  }
  await expect(verify(currentCode)).resolves.toMatchObject({ user: { id: player.id } });
  expect(await readOtp()).toEqual([]);
  await expect(verify(currentCode)).rejects.toMatchObject({ data: { reason: 'wrong_code' } });
  expect(await db.select().from(session).where(eq(session.userId, player.id))).toHaveLength(1);
});

const registrationInput = () =>
  RegisterInputSchema.parse({
    email: `${randomUUID()}@test.dev`,
    username: uniqueUsername(),
    password,
    acceptedTerms: true,
    acceptedAge: true,
  });

it('returns the same neutral response to simultaneous registrations of one email', async () => {
  const { db, identity, requestHeaders } = await credentialWorld(true);
  const input = registrationInput();
  const results = await Promise.all([
    registerUser(identity, input, requestHeaders),
    registerUser(identity, { ...input, username: uniqueUsername() }, requestHeaders),
  ]);
  expect(results).toEqual([{ status: 'check-email' }, { status: 'check-email' }]);
  const rows = await db.select().from(user).where(eq(user.email, input.email));
  expect(rows).toEqual([expect.objectContaining({ emailVerified: false })]);
  const [registered] = rows;
  if (!registered) {
    throw new Error('Missing registered account');
  }
  expect(
    await db.select().from(playerTable).where(eq(playerTable.userId, registered.id)),
  ).toHaveLength(1);
});

async function requestPhoneCode(phone: string) {
  const { db, identity, player, requestHeaders, smsCodes, makeRouter } = await credentialWorld();
  const { phoneVerification } = makeRouter();
  const signedIn = new Headers();
  await signIn(identity, { email: player.email, password }, requestHeaders, signedIn);
  const [{ id: sessionId }] = await db
    .select({ id: session.id })
    .from(session)
    .where(eq(session.userId, player.id));
  const context = {
    request: { headers: { cookie: cookie(signedIn) } },
    clientMeta: { ip: null, userAgent: null },
    auth: { userId: player.id, sessionId },
  };
  await call(phoneVerification.request, { phone, currentPassword: password }, { context });
  const code = smsCodes.at(-1);
  if (!code) {
    throw new Error('Missing phone verification code');
  }
  return {
    confirm: () => call(phoneVerification.confirm, { code }, { context }),
    savedPhone: () =>
      db
        .select({ phone: user.phoneNumber, isVerified: user.phoneVerified })
        .from(user)
        .where(eq(user.id, player.id)),
  };
}

it('gives a phone number to the first of two players who confirm it', async () => {
  const phone = `+1202${randomInt(2_000_000, 10_000_000)}`;
  const first = await requestPhoneCode(phone);
  const second = await requestPhoneCode(phone);
  await first.confirm();
  await expect(second.confirm()).rejects.toMatchObject({
    code: 'CONFLICT',
    message: 'Phone number is unavailable.',
  });
  await expect(first.savedPhone()).resolves.toEqual([{ phone, isVerified: true }]);
  await expect(second.savedPhone()).resolves.toEqual([{ phone: null, isVerified: false }]);
});

it('allows only one registration for a username and refuses registration from a blocked country', async () => {
  const { db, identity, registrationIp, requestHeaders, makeRouter } = await credentialWorld(true);
  const first = registrationInput();
  const second = { ...registrationInput(), username: first.username };
  const blocked = registrationInput();
  const { acceptedAge: _acceptedAge, ...ageUnconfirmed } = registrationInput();
  const handler = new RPCHandler({ register: makeRouter().register });
  for (const invalid of [ageUnconfirmed, { ...ageUnconfirmed, acceptedAge: false }]) {
    const request = new Request('http://localhost/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ json: invalid }),
    });
    const result = await handler.handle(request, {
      context: { request: { headers: requestHeaders }, clientMeta: { ip: null, userAgent: null } },
    });
    expect(result.response?.status).toBe(400);
  }
  expect(await db.select().from(user).where(eq(user.email, ageUnconfirmed.email))).toEqual([]);
  await expect(
    registerUser(identity, blocked, { 'x-real-ip': registrationIp }),
  ).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  expect(await db.select().from(user).where(eq(user.email, blocked.email))).toEqual([]);

  const results = await Promise.allSettled([
    registerUser(identity, first, requestHeaders),
    registerUser(identity, second, requestHeaders),
  ]);
  expect(results).toContainEqual({ status: 'fulfilled', value: { status: 'check-email' } });
  expect(results).toContainEqual({
    status: 'rejected',
    reason: expect.objectContaining({ message: 'Username is already in use' }),
  });
  expect(await db.select().from(user).where(eq(user.username, first.username))).toHaveLength(1);
});

it('commits an RG login block with session revocation and rolls back both with the caller transaction', async () => {
  const { db, identity, player, resolver, loginEnforcement, requestHeaders } =
    await credentialWorld();
  const input = { email: player.email, password };
  const headers = new Headers();
  await signIn(identity, input, requestHeaders, headers);
  const signedIn = new Headers({ cookie: cookie(headers) });
  const resolve = () => resolver.resolveUserId(signedIn);
  await expect(resolve()).resolves.toBe(player.id);
  const block = () =>
    db.transaction((tx) => loginEnforcement.block(player.id, { until: null }, tx));

  await expect(
    db.transaction(async (tx) => {
      await loginEnforcement.block(player.id, { until: null }, tx);
      throw new Error('Caller transaction failed');
    }),
  ).rejects.toThrow('Caller transaction failed');
  await expect(resolve()).resolves.toBe(player.id);
  const [rolledBack] = await db.select().from(user).where(eq(user.id, player.id));
  expect(rolledBack?.rgBlocked).toBe(false);

  await block();
  await expect(resolve()).resolves.toBeUndefined();
  await expect(signIn(identity, input, requestHeaders, new Headers())).rejects.toMatchObject({
    data: { code: 'RG_BLOCKED' },
  });
});

it('requires staff permission and a reason, and only resets an enrolled player once', async () => {
  const { db, events, identity, player, mail, makeRouter, resolver, requestHeaders } =
    await credentialWorld();
  const [staff, otherPlayer] = await Promise.all([
    seedUser(testDb, { role: 'admin' }),
    seedUser(testDb),
  ]);
  const router = makeRouter();
  const context = (userId: string) => ({
    request: { headers: {} },
    clientMeta: { ip: null, userAgent: null },
    auth: { userId },
  });
  const live = new Headers({
    cookie: await signInAndEnrolByEmail({ identity, mail, player, requestHeaders }),
  });
  await expect(resolver.resolveUserId(live)).resolves.toBe(player.id);
  const input = { userId: player.id, reason: 'Player reported a lost device' };
  const reset = router.adminSecurity.resetPlayerTwoFactor;
  const emit = vi.spyOn(events, 'emit');

  await expect(call(reset, input, { context: context(otherPlayer.id) })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await expect(
    call(reset, { ...input, reason: 'short' }, { context: context(staff.id) }),
  ).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });

  const results = await Promise.allSettled([
    call(reset, input, { context: context(staff.id) }),
    call(reset, input, { context: context(staff.id) }),
  ]);
  expect(results).toContainEqual({ status: 'fulfilled', value: { success: true } });
  expect(results).toContainEqual({
    status: 'rejected',
    reason: expect.objectContaining({ code: 'CONFLICT' }),
  });
  expect(mail.filter(({ key }) => key === 'twoFactorReset')).toHaveLength(1);
  expect(emit.mock.calls.filter(([topic]) => topic === 'identity.2fa.reset')).toEqual([
    [
      'identity.2fa.reset',
      expect.objectContaining({ userId: player.id, actorId: staff.id, reason: input.reason }),
    ],
  ]);
  expect(await db.select().from(twoFactor).where(eq(twoFactor.userId, player.id))).toEqual([]);
  await expect(resolver.resolveUserId(live)).resolves.toBeUndefined();
});

it('asks a player to set up 2FA again after a staff reset, without requiring it on every login', async () => {
  const world = await credentialWorld();
  const { db, player } = world;
  const staff = await seedUser(testDb, { role: 'admin' });
  const policy = createTwoFactorSetupPolicyService({ drizzle: testDb.drizzle });
  const controls = () => getSecurityControls(testDb.drizzle, player.id, 30);
  await signInAndEnrolByEmail(world);

  await call(
    world.makeRouter().adminSecurity.resetPlayerTwoFactor,
    { userId: player.id, reason: 'Player reported a lost device' },
    {
      context: {
        request: { headers: {} },
        clientMeta: { ip: null, userAgent: null },
        auth: { userId: staff.id },
      },
    },
  );

  await expect(policy.isSetupRequired(player.id)).resolves.toBe(true);
  await expect(controls()).resolves.toMatchObject({
    twoFactorEnabled: false,
    requireTwoFactorOnLogin: false,
    twoFactorSetupRequired: true,
  });

  const headers = new Headers();
  await signIn(world.identity, { email: player.email, password }, world.requestHeaders, headers);
  const signedIn = { cookie: cookie(headers) };
  const { backupCodes } = await enableTwoFactor(
    world.identity,
    { password, method: 'email' },
    signedIn,
    new Headers(),
  );
  const code = backupCodes[0];
  if (!code) {
    throw new Error('Missing backup code');
  }
  const emit = vi.spyOn(world.events, 'emit');
  await verifyTwoFactor(
    world.identity,
    { code, method: 'backup_code', trustDevice: false },
    signedIn,
    new Headers(),
  );
  await expect(policy.isSetupRequired(player.id)).resolves.toBe(true);
  expect(emit.mock.calls.filter(([topic]) => topic === 'identity.2fa.enabled')).toEqual([]);

  const secondCode = backupCodes[1];
  if (!secondCode) {
    throw new Error('Missing second backup code');
  }
  await expect(
    disableTwoFactor(
      world.identity,
      { password, method: 'backup_code', code: secondCode },
      signedIn,
      new Headers(),
    ),
  ).rejects.toMatchObject({ code: 'UNPROCESSABLE_CONTENT' });
  await expect(policy.isSetupRequired(player.id)).resolves.toBe(true);

  const enrolment = world.mail.at(-1);
  if (enrolment?.key !== 'twoFactorOtp') {
    throw new Error('Missing enrolment code');
  }
  await verifyTwoFactor(
    world.identity,
    { code: enrolment.data.otp, method: 'otp', trustDevice: false },
    signedIn,
    new Headers(),
  );
  expect(emit.mock.calls.filter(([topic]) => topic === 'identity.2fa.enabled')).toHaveLength(1);

  await expect(policy.isSetupRequired(player.id)).resolves.toBe(false);
  await expect(controls()).resolves.toMatchObject({
    twoFactorEnabled: true,
    requireTwoFactorOnLogin: false,
    twoFactorSetupRequired: false,
  });
  const [row] = await db
    .select({ pending: user.twoFactorSetupPending })
    .from(user)
    .where(eq(user.id, player.id));
  expect(row?.pending).toBe(false);
});

it('returns the same error for bad credentials and keeps IP throttling separate from account strikes', async () => {
  const { db, identity, player, requestHeaders } = await credentialWorld(false, 2);
  const login = (email: string, headers = requestHeaders) =>
    signIn(identity, { email, password: 'wrong-passphrase' }, headers, new Headers());
  const unknownEmail = `${randomUUID()}@test.dev`;

  const results = await Promise.allSettled([login(player.email), login(unknownEmail)]);
  const [known, unknown] = results;
  expect(known).toMatchObject({ status: 'rejected', reason: { code: 'UNAUTHORIZED' } });
  expect(unknown).toEqual(known);
  await expect(login(player.email)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });

  const strikes = async () => {
    const [row] = await db.select().from(user).where(eq(user.id, player.id));
    return row?.failedLoginAttempts;
  };
  expect(await strikes()).toBe(1);
  await expect(login(player.email, { 'x-real-ip': uniqueIp() })).rejects.toMatchObject({
    code: 'UNAUTHORIZED',
  });
  expect(await strikes()).toBe(2);
});

it('signs in by username in any case and locks only username sign-in after repeated failures', async () => {
  const { db, identity, player, requestHeaders } = await credentialWorld();
  const byUsername = (username: string, attempt: string) =>
    signIn(
      identity,
      LoginInputSchema.parse({ username, password: attempt }),
      requestHeaders,
      new Headers(),
    );

  await expect(byUsername(player.username.toUpperCase(), password)).resolves.toMatchObject({
    user: { id: player.id },
  });

  for (let attempt = 0; attempt < 5; attempt++) {
    const typed = attempt % 2 === 0 ? player.username : player.username.toUpperCase();
    await expect(byUsername(typed, 'wrong-passphrase')).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  }
  await expect(byUsername(player.username, password)).rejects.toMatchObject({
    data: { code: 'ACCOUNT_LOCKED' },
  });

  const [row] = await db.select().from(user).where(eq(user.id, player.id));
  expect(row).toMatchObject({ failedLoginAttempts: 0, lockoutUntil: null });
  await expect(
    signIn(identity, { email: player.email, password }, requestHeaders, new Headers()),
  ).resolves.toMatchObject({ user: { id: player.id } });
});

it('refuses username sign-in while email sign-in failures hold the account locked, without naming the lock', async () => {
  const { identity, player, requestHeaders } = await credentialWorld();
  const byEmail = () =>
    signIn(
      identity,
      { email: player.email, password: 'wrong-passphrase' },
      requestHeaders,
      new Headers(),
    );
  for (let attempt = 0; attempt < 4; attempt++) {
    await byEmail().catch(() => undefined);
  }
  await expect(byEmail()).rejects.toMatchObject({ data: { code: 'ACCOUNT_LOCKED' } });
  const byUsername = (username: string, attempt: string) =>
    signIn(
      identity,
      LoginInputSchema.parse({ username, password: attempt }),
      requestHeaders,
      new Headers(),
    ).catch((error: unknown) => error);

  const [locked, unknown] = await Promise.all([
    byUsername(player.username, password),
    byUsername(uniqueUsername(), 'wrong-passphrase'),
  ]);
  expect(locked).toMatchObject({ code: 'UNAUTHORIZED' });
  expect(locked).toEqual(unknown);
});

it('records a username lockout against the account and lets staff unlock it', async () => {
  const { events, identity, player, requestHeaders } = await credentialWorld();
  const emit = vi.spyOn(events, 'emit');
  const byUsername = (attempt: string) =>
    signIn(
      identity,
      LoginInputSchema.parse({ username: player.username, password: attempt }),
      requestHeaders,
      new Headers(),
    );
  for (let attempt = 0; attempt < 5; attempt++) {
    await byUsername('wrong-passphrase').catch(() => undefined);
  }
  await expect(byUsername(password)).rejects.toMatchObject({ data: { code: 'ACCOUNT_LOCKED' } });
  expect(emit).toHaveBeenCalledWith(
    'identity.user.lockout.triggered',
    expect.objectContaining({ userId: player.id, email: player.email }),
  );

  await unlockUser(identity, player.id, player.id);

  await expect(byUsername(password)).resolves.toMatchObject({ user: { id: player.id } });
});

it('answers a wrong password for a known username like one for an unknown username', async () => {
  const { identity, player, requestHeaders } = await credentialWorld();
  const failure = (input: { username: string } | { email: string }) =>
    signIn(
      identity,
      LoginInputSchema.parse({ ...input, password: 'wrong-passphrase' }),
      requestHeaders,
      new Headers(),
    ).catch((error: unknown) => error);

  const [known, unknownUsername, unknownEmail] = await Promise.all([
    failure({ username: player.username }),
    failure({ username: uniqueUsername() }),
    failure({ email: `${randomUUID()}@test.dev` }),
  ]);
  expect(known).toMatchObject({ code: 'UNAUTHORIZED' });
  expect(unknownUsername).toEqual(known);
  expect(unknownEmail).toEqual(known);
});

it('refuses a login that names both or neither of email and username', () => {
  expect(LoginInputSchema.safeParse({ password }).success).toBe(false);
  expect(
    LoginInputSchema.safeParse({ email: 'a@test.dev', username: 'abc', password }).success,
  ).toBe(false);
});

describe('the change-email code mail', () => {
  const requestChange = async (
    world: Awaited<ReturnType<typeof credentialWorld>>,
    newEmail: string,
  ) => {
    const headers = new Headers();
    await signIn(
      world.identity,
      { email: world.player.email, password },
      world.requestHeaders,
      headers,
    );
    await requestEmailChange(
      world.identity,
      { newEmail, currentPassword: password },
      { ...world.requestHeaders, cookie: cookie(headers) },
      new Headers(),
    );
    return world.toAddressMail.filter(({ template }) => template.key === 'emailChangeConfirmation');
  };

  it('carries the requester own code, name and language, read when the mail is sent', async () => {
    const world = await credentialWorld();
    const { db, player } = world;
    const setAccount = (values: Partial<typeof user.$inferInsert>) =>
      db.update(user).set(values).where(eq(user.id, player.id));
    await setAccount({ antiPhishingCode: 'Kp2-Falcon', language: 'de' });

    const firstEmail = `first-${randomUUID()}@test.dev`;
    const [first] = await requestChange(world, firstEmail);
    expect(first).toMatchObject({
      email: firstEmail,
      antiPhishingCode: 'Kp2-Falcon',
      recipientName: player.username,
      locale: 'de',
    });

    await setAccount({ antiPhishingCode: 'Nu7-Heron' });
    const secondEmail = `second-${randomUUID()}@test.dev`;
    const sent = await requestChange(world, secondEmail);
    expect(sent.at(-1)).toMatchObject({ email: secondEmail, antiPhishingCode: 'Nu7-Heron' });

    await setAccount({ antiPhishingCode: null });
    const thirdEmail = `third-${randomUUID()}@test.dev`;
    const bare = await requestChange(world, thirdEmail);
    expect(bare.at(-1)).toMatchObject({ email: thirdEmail, antiPhishingCode: null });
    expect(world.toUserMail).toEqual([]);
  });

  it('never routes through, or shows the code of, the account that owns the address it is sent to', async () => {
    const world = await credentialWorld();
    const { player: requester, identity } = world;
    await world.db
      .update(user)
      .set({ antiPhishingCode: 'Kp2-Falcon' })
      .where(eq(user.id, requester.id));
    const other = await seedUser(testDb, { antiPhishingCode: 'Zz9-Owner', language: 'fr' });
    const template: MailTemplate = {
      key: 'emailChangeConfirmation',
      data: { otp: '123456', oldEmail: 'a***@test.dev', newEmail: other.email },
    };

    await dispatchOtpMail(identity, world.mailDispatch, {
      to: other.email,
      template,
      ownerUserId: requester.id,
    });

    expect(world.toUserMail).toEqual([]);
    expect(world.toAddressMail).toHaveLength(1);
    expect(world.toAddressMail[0]).toMatchObject({
      email: other.email,
      antiPhishingCode: 'Kp2-Falcon',
    });
    expect(world.toAddressMail[0]?.locale).toBe('en');
  });

  it('sends without a code when the requesting account is gone, never with the code of the address owner', async () => {
    const world = await credentialWorld();
    const other = await seedUser(testDb, { antiPhishingCode: 'Zz9-Owner', language: 'fr' });
    const template: MailTemplate = {
      key: 'emailChangeConfirmation',
      data: { otp: '123456', oldEmail: 'a***@test.dev', newEmail: other.email },
    };

    await dispatchOtpMail(world.identity, world.mailDispatch, {
      to: other.email,
      template,
      ownerUserId: randomUUID(),
    });

    expect(world.toUserMail).toEqual([]);
    expect(world.toAddressMail).toEqual([
      expect.objectContaining({ email: other.email, antiPhishingCode: null }),
    ]);
  });
});
