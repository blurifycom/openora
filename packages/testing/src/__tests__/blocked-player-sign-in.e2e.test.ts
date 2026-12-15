import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  newPlayer,
  readJson,
  type E2e,
  type TestClient,
} from '../index.js';
import { sentSmsCodes } from './support/test-sms-plugin.js';

const PASSWORD = 'password1234';
const SUSPENDED_MESSAGE = 'This account has been suspended and can no longer be used.';
const CLOSED_MESSAGE = 'This account has been closed and can no longer be used.';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-sms',
        path: fileURLToPath(new URL('./support/test-sms-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterAll(async () => {
  await closeE2e(e2e);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

const post = (path: string, body: Record<string, unknown>) =>
  e2e.app.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const signIn = (email: string, password = PASSWORD) => post('/identity/login', { email, password });

async function blockedPlayer(status: 'suspended' | 'closed') {
  const account = await newPlayer(e2e.app, `blocked-${status}`);
  const phone = `+4479${randomInt(10_000_000, 99_999_999)}`;
  await db()
    .update(user)
    .set({ phoneNumber: phone, phoneVerified: true })
    .where(eq(user.id, account.userId));
  await db().update(player).set({ status }).where(eq(player.id, account.playerId));
  return { ...account, phone };
}

async function phoneLoginVerify(phone: string) {
  expect((await post('/identity/phone-login/request', { phone })).status).toBe(200);
  const code = sentSmsCodes(phone).at(-1);
  if (!code) {
    throw new Error(`no sms code recorded for ${phone}`);
  }
  return post('/identity/phone-login/verify', { phone, code });
}

describe('sign-in refusal for a suspended or closed player', () => {
  it('keeps the suspended refusal and names the status', async () => {
    const { email } = await blockedPlayer('suspended');
    const res = await signIn(email);

    expect(res.status).toBe(403);
    expect(await readJson(res)).toMatchObject({
      code: 'FORBIDDEN',
      message: SUSPENDED_MESSAGE,
      data: { code: 'ACCOUNT_SUSPENDED', accountStatus: 'suspended' },
    });
  });

  it('says the account is closed and names the status', async () => {
    const { email } = await blockedPlayer('closed');
    const res = await signIn(email);

    expect(res.status).toBe(403);
    expect(await readJson(res)).toMatchObject({
      code: 'FORBIDDEN',
      message: CLOSED_MESSAGE,
      data: { code: 'ACCOUNT_SUSPENDED', accountStatus: 'closed' },
    });
  });

  it('refuses a phone sign-in the same way for each status', async () => {
    const suspended = await blockedPlayer('suspended');
    const suspendedRes = await phoneLoginVerify(suspended.phone);
    expect(suspendedRes.status).toBe(403);
    expect(await readJson(suspendedRes)).toMatchObject({
      message: SUSPENDED_MESSAGE,
      data: { reason: 'account_suspended', accountStatus: 'suspended' },
    });

    const closed = await blockedPlayer('closed');
    const closedRes = await phoneLoginVerify(closed.phone);
    expect(closedRes.status).toBe(403);
    expect(await readJson(closedRes)).toMatchObject({
      message: CLOSED_MESSAGE,
      data: { reason: 'account_suspended', accountStatus: 'closed' },
    });
  });

  it('lets the responsible-gambling block win over a closed account', async () => {
    const { email, userId } = await blockedPlayer('closed');
    await db().update(user).set({ rgBlocked: true }).where(eq(user.id, userId));
    const res = await signIn(email);

    expect(res.status).toBe(403);
    const body = await readJson(res);
    expect(body.data).toEqual({ code: 'RG_BLOCKED' });
  });

  it('does not reveal a closed account to a wrong password', async () => {
    const { email } = await blockedPlayer('closed');
    const active = await newPlayer(e2e.app, 'wrong-password-active');
    const res = await signIn(email, 'not-the-password');
    const activeRes = await signIn(active.email, 'not-the-password');

    expect(res.status).toBe(401);
    expect(activeRes.status).toBe(401);
    const raw = await res.text();
    expect(raw).not.toContain('accountStatus');
    expect(raw).not.toContain('closed');
    expect(JSON.parse(raw).data.code).toBe('INVALID_EMAIL_OR_PASSWORD');
    expect(JSON.parse(raw)).toEqual(await readJson(activeRes));
  });

  it('an admin close via status ends the live session', async () => {
    const account = await newPlayer(e2e.app, 'live-close');
    const client = await asPlayer(e2e.app.app, { email: account.email, password: PASSWORD });
    expect(await hasLiveSession(client)).toBe(true);

    const admin = await asAdmin(e2e.app.app);
    expect((await admin.patch(`/players/${account.playerId}`, { status: 'closed' })).status).toBe(
      200,
    );

    expect(await hasLiveSession(client)).toBe(false);
    expect((await client.get('/profile')).status).toBe(401);
  });

  it('an admin suspension ends the live session', async () => {
    const account = await newPlayer(e2e.app, 'live-suspend');
    const client = await asPlayer(e2e.app.app, { email: account.email, password: PASSWORD });
    expect(await hasLiveSession(client)).toBe(true);

    const admin = await asAdmin(e2e.app.app);
    expect(
      (await admin.patch(`/players/${account.playerId}`, { status: 'suspended' })).status,
    ).toBe(200);

    expect(await hasLiveSession(client)).toBe(false);
  });

  it('an admin removal ends the live session', async () => {
    const account = await newPlayer(e2e.app, 'live-remove');
    const client = await asPlayer(e2e.app.app, { email: account.email, password: PASSWORD });
    expect(await hasLiveSession(client)).toBe(true);

    const admin = await asAdmin(e2e.app.app);
    expect((await admin.del(`/players/${account.playerId}`)).status).toBe(200);

    expect(await hasLiveSession(client)).toBe(false);
  });

  it('a closed player an admin reinstates signs in again', async () => {
    const account = await newPlayer(e2e.app, 'reinstated');
    const admin = await asAdmin(e2e.app.app);
    await admin.patch(`/players/${account.playerId}`, { status: 'closed' });
    expect((await signIn(account.email, PASSWORD)).status).toBe(403);

    expect((await admin.patch(`/players/${account.playerId}`, { status: 'active' })).status).toBe(
      200,
    );

    expect((await signIn(account.email, PASSWORD)).status).toBe(200);
  });
});

async function hasLiveSession(client: TestClient) {
  const response = await client.get('/identity/me');
  expect(response.status).toBe(200);
  return (await readJson(response)) !== null;
}
