import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import {
  phoneVerificationSession,
  smsOtpSession,
  twoFactor,
  user,
} from '@openora/core/pam/schema/identity';
import { bootE2e, closeE2e, newPlayer, readJson, type E2e } from '../index.js';
import type { TestClient } from '../request.js';
import {
  resetSms,
  sentSmsCodes,
  smsAttempts,
  smsProviderDown,
  smsProviderUp,
} from './support/test-sms-plugin.js';
import {
  mailAttempts,
  mailDispatchDownFor,
  mailDispatchUp,
  resetMail,
} from './support/test-mail-plugin.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-sms',
        path: fileURLToPath(new URL('./support/test-sms-plugin.ts', import.meta.url)),
      },
      {
        id: 'testing-mail-dispatch',
        path: fileURLToPath(new URL('./support/test-mail-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterEach(() => {
  resetSms();
  resetMail();
});

afterAll(async () => {
  await closeE2e(e2e);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

const uniquePhone = () => `+4479${randomInt(10_000_000, 99_999_999)}`;

const lastCode = (phone: string) => {
  const code = sentSmsCodes(phone).at(-1);
  if (!code) {
    throw new Error(`no sms code recorded for ${phone}`);
  }
  return code;
};

const requestVerification = (client: TestClient, phone: string) =>
  client.post('/identity/phone-verification/request', { phone, currentPassword: 'password1234' });

const confirmVerification = (client: TestClient, code: string) =>
  client.post('/identity/phone-verification/confirm', { code });

const requestPhoneLogin = (phone: string) =>
  e2e.app.app.request('/identity/phone-login/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone }),
  });

const verifyPhoneLogin = (phone: string, code: string) =>
  e2e.app.app.request('/identity/phone-login/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone, code }),
  });

async function expectDeliveryFailure(res: Response, phone: string) {
  expect(res.status).toBe(503);
  const raw = await res.text();
  expect(JSON.parse(raw)).toEqual({
    defined: false,
    code: 'SERVICE_UNAVAILABLE',
    status: 503,
    message: 'Could not send your verification code. Please try again.',
    data: { reason: 'otp_delivery_failed' },
  });
  expect(raw).not.toMatch(/\b\d{6}\b/);
  expect(raw).not.toContain('vendor');
  expect(raw).not.toContain('invalid sender id');
  expect(raw).not.toContain(phone.slice(1));
}

async function newPlayerWithVerifiedPhone(prefix: string) {
  const player = await newPlayer(e2e.app, prefix);
  const phone = uniquePhone();
  await db()
    .update(user)
    .set({ phoneNumber: phone, phoneVerified: true })
    .where(eq(user.id, player.userId));
  return { ...player, phone };
}

const verificationRow = async (userId: string) => {
  const [row] = await db()
    .select()
    .from(phoneVerificationSession)
    .where(eq(phoneVerificationSession.userId, userId));
  return row;
};

const phoneLoginRow = async (userId: string) => {
  const [row] = await db().select().from(smsOtpSession).where(eq(smsOtpSession.userId, userId));
  return row;
};

const ageVerificationRow = (userId: string) =>
  db()
    .update(phoneVerificationSession)
    .set({ createdAt: sql`${phoneVerificationSession.createdAt} - interval '61 seconds'` })
    .where(eq(phoneVerificationSession.userId, userId));

const agePhoneLoginRow = (userId: string) =>
  db()
    .update(smsOtpSession)
    .set({ createdAt: sql`${smsOtpSession.createdAt} - interval '61 seconds'` })
    .where(eq(smsOtpSession.userId, userId));

const phoneVerifiedOf = async (userId: string) => {
  const [row] = await db()
    .select({ phoneVerified: user.phoneVerified, phoneNumber: user.phoneNumber })
    .from(user)
    .where(eq(user.id, userId));
  return row;
};

describe('otp sms delivery failure', () => {
  it('answers 503 on a failed verification sms and lets the player retry at once', async () => {
    const { client, userId } = await newPlayer(e2e.app, 'otp-verify-retry');
    const phone = uniquePhone();
    smsProviderDown(phone);

    await expectDeliveryFailure(await requestVerification(client, phone), phone);
    expect(await verificationRow(userId)).toBeUndefined();

    smsProviderUp(phone);
    expect((await requestVerification(client, phone)).status).toBe(200);
    expect((await confirmVerification(client, lastCode(phone))).status).toBe(200);
    expect(await phoneVerifiedOf(userId)).toEqual({ phoneVerified: true, phoneNumber: phone });
  });

  it('answers 503 on a failed phone-login sms and lets the player retry at once', async () => {
    const { phone } = await newPlayerWithVerifiedPhone('otp-login-retry');
    smsProviderDown(phone);

    await expectDeliveryFailure(await requestPhoneLogin(phone), phone);

    smsProviderUp(phone);
    expect((await requestPhoneLogin(phone)).status).toBe(200);
    const verified = await verifyPhoneLogin(phone, lastCode(phone));
    expect(verified.status).toBe(200);
    expect(verified.headers.get('set-cookie')).toBeTruthy();
  });

  it('keeps the resend cooldown after a delivered code', async () => {
    const { client } = await newPlayer(e2e.app, 'otp-cooldown');
    const verifyPhone = uniquePhone();
    expect((await requestVerification(client, verifyPhone)).status).toBe(200);
    const verifyAgain = await requestVerification(client, verifyPhone);
    expect(verifyAgain.status).toBe(429);
    expect((await readJson(verifyAgain)).data.retryAfterMs).toBeGreaterThan(0);

    const { phone } = await newPlayerWithVerifiedPhone('otp-login-cooldown');
    expect((await requestPhoneLogin(phone)).status).toBe(200);
    const loginAgain = await requestPhoneLogin(phone);
    expect(loginAgain.status).toBe(429);
    expect((await readJson(loginAgain)).data.retryAfterMs).toBeGreaterThan(0);
  });

  it('keeps the prior verification code when a resend fails', async () => {
    const { client, userId } = await newPlayer(e2e.app, 'otp-verify-prior');
    const phone = uniquePhone();
    expect((await requestVerification(client, phone)).status).toBe(200);
    const codeA = lastCode(phone);
    await ageVerificationRow(userId);
    const before = await verificationRow(userId);

    smsProviderDown(phone);
    await expectDeliveryFailure(await requestVerification(client, phone), phone);
    expect(await verificationRow(userId)).toEqual(before);

    expect((await confirmVerification(client, codeA)).status).toBe(200);
    expect(await phoneVerifiedOf(userId)).toEqual({ phoneVerified: true, phoneNumber: phone });
  });

  it('keeps the prior phone-login code when a resend fails', async () => {
    const { userId, phone } = await newPlayerWithVerifiedPhone('otp-login-prior');
    expect((await requestPhoneLogin(phone)).status).toBe(200);
    const codeA = lastCode(phone);
    await agePhoneLoginRow(userId);
    const before = await phoneLoginRow(userId);

    smsProviderDown(phone);
    await expectDeliveryFailure(await requestPhoneLogin(phone), phone);
    expect(await phoneLoginRow(userId)).toEqual(before);

    expect((await verifyPhoneLogin(phone, codeA)).status).toBe(200);
  });

  it('keeps the failed attempt count when a resend fails', async () => {
    const { client, userId } = await newPlayer(e2e.app, 'otp-verify-attempts');
    const phone = uniquePhone();
    expect((await requestVerification(client, phone)).status).toBe(200);
    const wrong = lastCode(phone) === '000000' ? '111111' : '000000';
    expect((await confirmVerification(client, wrong)).status).toBe(422);
    await ageVerificationRow(userId);

    smsProviderDown(phone);
    await expectDeliveryFailure(await requestVerification(client, phone), phone);
    expect((await verificationRow(userId))?.failedAttempts).toBe(1);

    const login = await newPlayerWithVerifiedPhone('otp-login-attempts');
    expect((await requestPhoneLogin(login.phone)).status).toBe(200);
    const wrongLogin = lastCode(login.phone) === '000000' ? '111111' : '000000';
    expect((await verifyPhoneLogin(login.phone, wrongLogin)).status).toBe(422);
    await agePhoneLoginRow(login.userId);

    smsProviderDown(login.phone);
    await expectDeliveryFailure(await requestPhoneLogin(login.phone), login.phone);
    expect((await phoneLoginRow(login.userId))?.failedAttempts).toBe(1);
  });

  it('answers decoys unchanged without attempting an sms', async () => {
    const unknown = uniquePhone();
    smsProviderDown(unknown);
    const decoy = await requestPhoneLogin(unknown);
    expect(decoy.status).toBe(200);
    expect(await readJson(decoy)).toEqual({
      expiresAt: expect.any(String),
      resendAfter: expect.any(String),
    });
    expect(smsAttempts(unknown)).toBe(0);

    const owner = await newPlayerWithVerifiedPhone('otp-decoy-owner');
    const { client } = await newPlayer(e2e.app, 'otp-decoy-claimant');
    smsProviderDown(owner.phone);
    const claimed = await requestVerification(client, owner.phone);
    expect(claimed.status).toBe(200);
    expect(await readJson(claimed)).toEqual({
      expiresAt: expect.any(String),
      resendAfter: expect.any(String),
    });
    expect(smsAttempts(owner.phone)).toBe(0);
  });

  it('answers 503 on a failed two-factor sms and lets the player retry', async () => {
    const { client, userId, phone } = await newPlayerWithVerifiedPhone('otp-2fa');
    await db()
      .update(user)
      .set({ twoFactorEnabled: true, twoFactorMethod: 'sms' })
      .where(eq(user.id, userId));
    smsProviderDown(phone);

    await expectDeliveryFailure(await client.post('/identity/2fa/otp/send', {}), phone);

    smsProviderUp(phone);
    expect((await client.post('/identity/2fa/otp/send', {})).status).toBe(200);
    expect(sentSmsCodes(phone)).toHaveLength(1);
    const verified = await client.post('/identity/2fa/verify', {
      code: lastCode(phone),
      method: 'otp',
    });
    expect(verified.status).toBe(200);
  });

  it('answers 503 when enabling sms two-factor while the provider is down', async () => {
    const { client, userId, phone } = await newPlayerWithVerifiedPhone('otp-enable-2fa');
    smsProviderDown(phone);

    await expectDeliveryFailure(
      await client.post('/identity/2fa/enable', { password: 'password1234', method: 'sms' }),
      phone,
    );
    expect(smsAttempts(phone)).toBe(1);

    const [state] = await db()
      .select({ enabled: user.twoFactorEnabled, method: user.twoFactorMethod })
      .from(user)
      .where(eq(user.id, userId));
    const secrets = await db().select().from(twoFactor).where(eq(twoFactor.userId, userId));
    expect(state?.enabled).toBe(false);
    expect(secrets).toHaveLength(1);

    smsProviderUp(phone);
    const retried = await client.post('/identity/2fa/enable', {
      password: 'password1234',
      method: 'sms',
    });
    expect(retried.status).toBe(200);
    expect(sentSmsCodes(phone)).toHaveLength(1);
  });

  it('answers 503 on a failed two-factor email and lets the player retry', async () => {
    const { client, userId } = await newPlayer(e2e.app, 'otp-2fa-email');
    await db()
      .update(user)
      .set({ twoFactorEnabled: true, twoFactorMethod: 'email' })
      .where(eq(user.id, userId));
    const attemptsBefore = mailAttempts(userId);
    mailDispatchDownFor(userId);

    const failed = await client.post('/identity/2fa/otp/send', {});
    expect(failed.status).toBe(503);
    const raw = await failed.text();
    expect(JSON.parse(raw)).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'Could not send your verification code. Please try again.',
      data: { reason: 'otp_delivery_failed' },
    });
    expect(raw).not.toContain('vendor outage');
    expect(raw).not.toContain('mail queue');
    expect(mailAttempts(userId) - attemptsBefore).toBe(1);

    mailDispatchUp(userId);
    expect((await client.post('/identity/2fa/otp/send', {})).status).toBe(200);
  });

  it('counts failed sends toward the request rate limit', async () => {
    const { client } = await newPlayer(e2e.app, 'otp-rate-limit');
    const phone = uniquePhone();
    smsProviderDown(phone);
    for (let attempt = 0; attempt < 3; attempt++) {
      await expectDeliveryFailure(await requestVerification(client, phone), phone);
    }
    const limited = await requestVerification(client, phone);
    expect(limited.status).toBe(429);
    expect(await readJson(limited)).toMatchObject({
      message: 'Too many requests. Please try again later.',
    });
    expect(smsAttempts(phone)).toBe(3);
  });
});
