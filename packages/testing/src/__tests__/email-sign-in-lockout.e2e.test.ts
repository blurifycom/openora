import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootE2e, closeE2e, newPlayer, readJson, type E2e } from '../index.js';

const PASSWORD = 'password1234';
const WRONG_PASSWORD = 'not the password 123';
const MAX_ATTEMPTS = 5;

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(async () => {
  await closeE2e(e2e);
});

function visitorAddress(): string {
  return `198.19.${randomInt(1, 255)}.${randomInt(1, 255)}`;
}

function signIn(email: string, password: string, address: string) {
  return e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': address },
    body: JSON.stringify({ email, password }),
  });
}

describe('email sign-in lockout', () => {
  it('counts down attempts left, locks the email after five wrong passwords, and refuses the right password while locked', async () => {
    const account = await newPlayer(e2e.app, 'email-lockout');
    const address = visitorAddress();

    const remaining: unknown[] = [];
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      const refused = await signIn(account.email, WRONG_PASSWORD, address);
      expect(refused.status).toBe(401);
      remaining.push((await readJson(refused)).data.attemptsRemaining);
    }
    expect(remaining).toEqual([4, 3, 2, 1]);

    const locking = await signIn(account.email, WRONG_PASSWORD, address);
    expect(locking.status).toBe(401);
    const lockBody = await readJson(locking);
    expect(lockBody.data.code).toBe('ACCOUNT_LOCKED');
    expect(Date.parse(lockBody.data.lockoutUntil)).toBeGreaterThan(Date.now());

    const refusedWhileLocked = await signIn(account.email, PASSWORD, address);
    expect(refusedWhileLocked.status).toBe(401);
    expect((await readJson(refusedWhileLocked)).data.code).toBe('ACCOUNT_LOCKED');

    const other = await newPlayer(e2e.app, 'email-lockout-other');
    expect((await signIn(other.email, PASSWORD, address)).status).toBe(200);
  });

  it('resets the failure count after a successful sign-in', async () => {
    const account = await newPlayer(e2e.app, 'email-lockout-reset');
    const address = visitorAddress();

    for (let attempt = 0; attempt < MAX_ATTEMPTS - 1; attempt++) {
      expect((await signIn(account.email, WRONG_PASSWORD, address)).status).toBe(401);
    }
    expect((await signIn(account.email, PASSWORD, address)).status).toBe(200);

    const afterReset = await signIn(account.email, WRONG_PASSWORD, address);
    expect(afterReset.status).toBe(401);
    expect((await readJson(afterReset)).data.attemptsRemaining).toBe(MAX_ATTEMPTS - 1);
  });
});
