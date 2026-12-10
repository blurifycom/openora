import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { MAIL_DISPATCH } from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import {
  asAdmin,
  bootE2e,
  clearCapturedEmails,
  closeE2e,
  newPlayer,
  registrationRequestHeaders,
  waitForEmail,
  type E2e,
} from '../index.js';
import { renderedWith, resetRenderContexts } from './support/test-render-context-plugin.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-render-context',
        path: fileURLToPath(new URL('./support/test-render-context-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterEach(() => {
  resetRenderContexts();
  clearCapturedEmails();
});

afterAll(async () => {
  await closeE2e(e2e);
});

const post = (path: string, body: unknown) =>
  e2e.app.app.request(path, {
    method: 'POST',
    headers: registrationRequestHeaders(),
    body: JSON.stringify(body),
  });

async function settleRegistrationMail(email: string) {
  await waitForEmail(email, (m) => /welcome/i.test(m.subject));
  clearCapturedEmails();
  resetRenderContexts();
}

async function resetMailContext(email: string) {
  const res = await e2e.app.app.request('/identity/password/forgot', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  await waitForEmail(email, (mail) => mail.subject === 'Reset your password');
  return renderedWith('resetPasswordOtp')
    .filter(({ template }) => template.key === 'resetPasswordOtp' && template.data.email === email)
    .map(({ context }) => context);
}

describe('the play-restricted render context', () => {
  it('renders a mail to an eligible player as not play-restricted', async () => {
    const player = await newPlayer(e2e.app, 'render-eligible');
    expect(await resetMailContext(player.email)).toEqual([{ playRestricted: false }]);
  });

  it('renders a mail to a cooling-off player as play-restricted and still sends it', async () => {
    const player = await newPlayer(e2e.app, 'render-cooling-off');
    const cooling = await player.client.post('/compliance/rg/cooling-off', { durationHours: 24 });
    expect(cooling.status).toBe(200);
    expect(await resetMailContext(player.email)).toEqual([{ playRestricted: true }]);
  });

  it('renders an address mail to an eligible owner as not play-restricted', async () => {
    const player = await newPlayer(e2e.app, 'render-address');
    const set = await player.client.post('/identity/security/anti-phishing-code', {
      code: 'Kp2-Falcon',
    });
    expect(set.status).toBe(200);
    await waitForEmail(player.email, (mail) => mail.subject === 'Your anti-phishing code changed');
    expect(renderedWith('securityAntiPhishingCodeChanged').map(({ context }) => context)).toEqual([
      { playRestricted: false },
    ]);
  });

  it('renders an address mail to a self-excluded owner as play-restricted', async () => {
    const player = await newPlayer(e2e.app, 'render-address-excluded');
    const admin = await asAdmin(e2e.app.app);
    const excluded = await admin.patch(`/players/${player.playerId}`, { status: 'self_excluded' });
    expect(excluded.status).toBe(200);
    const set = await player.client.post('/identity/security/anti-phishing-code', {
      code: 'Kp2-Falcon',
    });
    expect(set.status).toBe(200);
    await waitForEmail(player.email, (mail) => mail.subject === 'Your anti-phishing code changed');
    expect(renderedWith('securityAntiPhishingCodeChanged').map(({ context }) => context)).toEqual([
      { playRestricted: true },
    ]);
  });

  it('renders the email-change code and both change notices to a self-excluded owner as play-restricted', async () => {
    const player = await newPlayer(e2e.app, 'render-email-change-excluded');
    const admin = await asAdmin(e2e.app.app);
    const excluded = await admin.patch(`/players/${player.playerId}`, { status: 'self_excluded' });
    expect(excluded.status).toBe(200);
    const newEmail = `moved-${randomUUID()}@e2e.test`;
    const requested = await player.client.post('/identity/email/change/request', {
      newEmail,
      currentPassword: 'password1234',
    });
    expect(requested.status).toBe(200);
    const codeMail = await waitForEmail(
      newEmail,
      (mail) => mail.subject === 'Confirm your new email address',
    );
    const otp = /\b(\d{6})\b/.exec(codeMail.text)?.[1];
    expect(otp).toBeDefined();
    const confirmed = await player.client.post('/identity/email/change/confirm', {
      newEmail,
      otp,
    });
    expect(confirmed.status).toBe(200);
    const isChangedNotice = (mail: { subject: string }) =>
      mail.subject === 'Your email address was changed';
    await waitForEmail(player.email, isChangedNotice);
    await waitForEmail(newEmail, isChangedNotice);
    expect(renderedWith('emailChangeConfirmation').map(({ context }) => context)).toEqual([
      { playRestricted: true },
    ]);
    const notices = renderedWith('emailChanged').map(({ template, context }) => ({
      isNewAddress: template.key === 'emailChanged' ? template.data.isNewAddress : undefined,
      context,
    }));
    expect(notices).toHaveLength(2);
    expect(notices).toEqual(
      expect.arrayContaining([
        { isNewAddress: false, context: { playRestricted: true } },
        { isNewAddress: true, context: { playRestricted: true } },
      ]),
    );
  });

  it('a self-excluded player can still complete a password reset with the OTP from the restricted mail', async () => {
    const player = await newPlayer(e2e.app, 'wt-reset');
    expect(
      (
        await player.client.post('/compliance/rg/self-exclusion', {
          isPermanent: true,
          confirm: true,
        })
      ).status,
    ).toBe(200);
    expect((await post('/identity/password/forgot', { email: player.email })).status).toBe(200);
    const mail = await waitForEmail(player.email, (m) => m.subject === 'Reset your password');
    expect(renderedWith('resetPasswordOtp').map((r) => r.context)).toEqual([
      { playRestricted: true },
    ]);
    const otp = /\b(\d{6})\b/.exec(mail.text)?.[1];
    expect(otp).toBeDefined();
    expect((await post('/identity/password/verify-otp', { email: player.email, otp })).status).toBe(
      200,
    );
    const reset = await post('/identity/password/reset', {
      email: player.email,
      otp,
      newPassword: 'newpassword5678',
    });
    expect(reset.status).toBe(200);
  });

  it('a verification-code mail to a self-excluded player renders restricted and is sent', async () => {
    const player = await newPlayer(e2e.app, 'wt-verify');
    expect(
      (
        await player.client.post('/compliance/rg/self-exclusion', {
          isPermanent: true,
          confirm: true,
        })
      ).status,
    ).toBe(200);
    await e2e.app.container
      .get(DRIZZLE)
      .db.update(user)
      .set({ emailVerified: false })
      .where(eq(user.id, player.userId));
    clearCapturedEmails();
    resetRenderContexts();
    expect((await post('/identity/email/verify/send', { email: player.email })).status).toBe(200);
    await waitForEmail(player.email, (m) => /verify/i.test(m.subject));
    expect(renderedWith('verifyEmail').map((r) => r.context)).toEqual([{ playRestricted: true }]);
  });

  it('a welcome mail to a self-excluded player drops promotions and renders restricted', async () => {
    const player = await newPlayer(e2e.app, 'wt-welcome');
    await settleRegistrationMail(player.email);
    expect(
      (
        await player.client.post('/compliance/rg/self-exclusion', {
          isPermanent: true,
          confirm: true,
        })
      ).status,
    ).toBe(200);
    await e2e.app.container.get(MAIL_DISPATCH).toUser({
      userId: player.userId,
      template: { key: 'welcome', data: { promotionsEligible: true } },
      idempotencyKey: `wt-welcome:${player.userId}`,
    });
    await waitForEmail(player.email, (m) => /welcome/i.test(m.subject));
    const seen = renderedWith('welcome');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.template.data).toEqual({ promotionsEligible: false });
    expect(seen[0]?.context).toEqual({ playRestricted: true });
  });

  it('a welcome mail to an eligible player keeps promotions only when not restricted', async () => {
    const player = await newPlayer(e2e.app, 'wt-welcome-ok');
    await settleRegistrationMail(player.email);
    await e2e.app.container.get(MAIL_DISPATCH).toUser({
      userId: player.userId,
      template: { key: 'welcome', data: { promotionsEligible: true } },
      idempotencyKey: `wt-welcome-ok:${player.userId}`,
    });
    await waitForEmail(player.email, (m) => /welcome/i.test(m.subject));
    const seen = renderedWith('welcome');
    expect(seen[0]?.template.data).toEqual({ promotionsEligible: true });
    expect(seen[0]?.context).toEqual({ playRestricted: false });
  });
});
