import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootE2e, closeE2e, newPlayer, readJson, waitForEmail, type E2e } from '../index.js';

const OLD_PASSWORD = 'password1234';
const NEW_PASSWORD = 'newpassword5678';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(e2e);
});

function post(path: string, body: unknown) {
  return e2e.app.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function signIn(email: string, password: string) {
  return post('/identity/login', { email, password });
}

describe('password reset codes', () => {
  it('answers a reset request for an unknown and a known email the same way', async () => {
    const player = await newPlayer(e2e.app, 'reset-enumeration');
    const unknown = await post('/identity/password/forgot', {
      email: `nobody-${randomUUID()}@e2e.test`,
    });
    const known = await post('/identity/password/forgot', { email: player.email });

    expect(known.status).toBe(unknown.status);
    expect(await readJson(known)).toEqual(await readJson(unknown));
  });

  it('resets the password with the emailed code once, and the old password stops working', async () => {
    const player = await newPlayer(e2e.app, 'reset-single-use');
    expect((await post('/identity/password/forgot', { email: player.email })).status).toBe(200);
    const mail = await waitForEmail(player.email, (m) => m.subject === 'Reset your password');
    const otp = /\b(\d{6})\b/.exec(mail.text)?.[1];
    if (!otp) {
      throw new Error('no reset code in email');
    }

    expect((await post('/identity/password/verify-otp', { email: player.email, otp })).status).toBe(
      200,
    );
    expect(
      (
        await post('/identity/password/reset', {
          email: player.email,
          otp,
          newPassword: NEW_PASSWORD,
        })
      ).status,
    ).toBe(200);

    expect((await post('/identity/password/verify-otp', { email: player.email, otp })).status).toBe(
      400,
    );
    expect(
      (
        await post('/identity/password/reset', {
          email: player.email,
          otp,
          newPassword: 'anotherpassword9',
        })
      ).status,
    ).toBe(400);

    expect((await signIn(player.email, OLD_PASSWORD)).status).toBe(401);
    expect((await signIn(player.email, NEW_PASSWORD)).status).toBe(200);
  });
});
