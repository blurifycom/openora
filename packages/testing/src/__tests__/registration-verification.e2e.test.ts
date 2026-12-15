import { randomUUID } from 'node:crypto';
import { like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
import { verification } from '@openora/core/pam/schema/identity';
import {
  bootE2e,
  closeE2e,
  newPlayer,
  readJson,
  submitRegistration,
  verificationOtpFor,
  waitForEmail,
  type E2e,
} from '../index.js';

const PASSWORD = 'password1234';
const OTHER_PASSWORD = 'another-password-123';
const EXISTING_ACCOUNT_SUBJECT = 'You already have an account';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(e2e);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)?.[1];

const signInWith = (email: string, password: string) =>
  e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });

describe('registration with an email that already has an account', () => {
  it('answers a duplicate registration the same way as a fresh one and mails the existing owner', async () => {
    const existing = await newPlayer(e2e.app, 'registration-duplicate');
    const duplicate = await submitRegistration(e2e.app, {
      email: existing.email,
      password: OTHER_PASSWORD,
    });
    const fresh = await submitRegistration(e2e.app, {
      email: `fresh-${randomUUID()}@e2e.test`,
    });

    expect(duplicate.status).toBe(fresh.status);
    expect(await readJson(duplicate)).toEqual(await readJson(fresh));

    expect((await signInWith(existing.email, OTHER_PASSWORD)).status).toBe(401);
    expect((await signInWith(existing.email, 'password1234')).status).toBe(200);

    const notice = await waitForEmail(
      existing.email,
      (m) => m.subject === EXISTING_ACCOUNT_SUBJECT,
    );
    expect(notice.subject).toBe(EXISTING_ACCOUNT_SUBJECT);
  });
});

describe('registration password length', () => {
  it('refuses an eleven character password and creates no account', async () => {
    const email = `short-password-${randomUUID()}@e2e.test`;
    const short = 'abcdefghijk';

    const refused = await submitRegistration(e2e.app, { email, password: short });
    expect(refused.status).toBe(400);

    const signIn = await e2e.app.app.request('/identity/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: short }),
    });
    expect(signIn.status).toBe(401);
  });
});

describe('email verification code after registration', () => {
  it('refuses an expired code without a session, and a fresh code from resend signs the player in', async () => {
    const email = `expired-code-${randomUUID()}@e2e.test`;
    expect((await submitRegistration(e2e.app, { email, password: PASSWORD })).status).toBe(200);
    const expiredOtp = await verificationOtpFor(email);

    await db()
      .update(verification)
      .set({ expiresAt: new Date(0) })
      .where(like(verification.identifier, `%${email}%`));

    const refused = await e2e.app.app.request('/identity/email/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp: expiredOtp }),
    });
    expect(refused.status).toBe(400);
    expect(refused.headers.get('set-cookie')).toBeNull();

    const resent = await e2e.app.app.request('/identity/email/verify/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    expect(resent.status).toBe(200);
    const freshMail = await waitForEmail(
      email,
      (m) =>
        /verify/i.test(m.subject) && codeIn(m.text) !== undefined && codeIn(m.text) !== expiredOtp,
    );
    const freshOtp = codeIn(freshMail.text);
    if (!freshOtp) {
      throw new Error('no fresh verification code in email');
    }

    const verified = await e2e.app.app.request('/identity/email/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp: freshOtp }),
    });
    expect(verified.status).toBe(200);
    expect(verified.headers.get('set-cookie')).toContain('session_token');
  });
});
