import { fileURLToPath } from 'node:url';
import { randomInt, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WITHDRAWAL_LOCK_TAG } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import {
  asAdmin,
  assignTag,
  bootE2e,
  closeE2e,
  readJson,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';
import { sentSmsCodes } from './support/test-sms-plugin.js';

const PASSWORD = 'password1234';
const COOLING_OFF_HOURS = 24;
const HOUR_MS = 3_600_000;

let e2e: E2e;
let admin: TestClient;

type Account = Awaited<ReturnType<typeof registerAndMaterializePlayer>> & { email: string };

async function newAccount(): Promise<Account> {
  const email = `restriction-${randomUUID()}@e2e.test`;
  return { ...(await registerAndMaterializePlayer(e2e.app, { email })), email };
}

const post = (path: string, body: Record<string, unknown>) =>
  e2e.app.app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const login = (email: string, password = PASSWORD) => post('/identity/login', { email, password });

async function coolOff(userId: string) {
  const lock = await admin.post(`/compliance/players/${userId}/cooling-off`, {
    userId,
    durationHours: COOLING_OFF_HOURS,
    reason: 'e2e cooling-off',
  });
  expect(lock.status).toBe(200);
}

async function accountWithPhone() {
  const account = await newAccount();
  const phone = `+4479${randomInt(10_000_000, 99_999_999)}`;
  await e2e.app.container
    .get(DRIZZLE)
    .db.update(user)
    .set({ phoneNumber: phone, phoneVerified: true })
    .where(eq(user.id, account.userId));
  return { ...account, phone };
}

async function phoneLoginVerify(phone: string, code?: string) {
  expect((await post('/identity/phone-login/request', { phone })).status).toBe(200);
  const sent = sentSmsCodes(phone).at(-1);
  if (!sent) {
    throw new Error(`no sms code recorded for ${phone}`);
  }
  return post('/identity/phone-login/verify', { phone, code: code ?? sent });
}

async function availability(client: TestClient): Promise<{ status: string }> {
  const res = await client.get('/wallet/withdrawal-availability');
  expect(res.status).toBe(200);
  return readJson(res);
}

beforeAll(async () => {
  const sms = {
    id: 'testing-sms',
    path: fileURLToPath(new URL('./support/test-sms-plugin.ts', import.meta.url)),
  };
  e2e = await bootE2e({ plugins: [...(await loadExtensions()), sms] });
  admin = await asAdmin(e2e.app.app);
});

afterAll(async () => {
  await closeE2e(e2e);
});

describe('a refused sign-in during a responsible-gambling block', () => {
  it('names the cooling-off period and when it ends', async () => {
    const account = await newAccount();
    const before = Date.now();
    await coolOff(account.userId);

    const res = await login(account.email);
    const body = await readJson(res);

    expect(res.status).toBe(403);
    expect(body.data).toMatchObject({ code: 'RG_BLOCKED', rgBlockKind: 'cooling_off' });
    const endsAt = Date.parse(body.data.rgBlockedUntil);
    expect(endsAt).toBeGreaterThanOrEqual(before + COOLING_OFF_HOURS * HOUR_MS);
    expect(endsAt).toBeLessThan(Date.now() + COOLING_OFF_HOURS * HOUR_MS + HOUR_MS);
  });

  it('names the cooling-off period and when it ends on a phone sign-in', async () => {
    const account = await accountWithPhone();
    const before = Date.now();
    await coolOff(account.userId);

    const res = await phoneLoginVerify(account.phone);
    const body = await readJson(res);

    expect(res.status).toBe(403);
    expect(body.data).toMatchObject({ reason: 'rg_blocked', rgBlockKind: 'cooling_off' });
    expect(Date.parse(body.data.rgBlockedUntil)).toBeGreaterThanOrEqual(
      before + COOLING_OFF_HOURS * HOUR_MS,
    );
  });

  it('gives no end time to a wrong password', async () => {
    const account = await newAccount();
    await coolOff(account.userId);

    const res = await login(account.email, 'not-the-password');
    const raw = await res.text();

    expect(res.status).toBe(401);
    expect(raw).not.toContain('rgBlockedUntil');
    expect(raw).not.toContain('cooling_off');
    expect(raw).not.toContain('RG_BLOCKED');
  });

  it('gives no end time to a wrong phone code', async () => {
    const account = await accountWithPhone();
    await coolOff(account.userId);

    const res = await phoneLoginVerify(account.phone, '000000');
    const raw = await res.text();

    expect(res.status).not.toBe(403);
    expect(raw).not.toContain('rgBlockedUntil');
    expect(raw).not.toContain('cooling_off');
    expect(raw).not.toContain('rg_blocked');
  });

  it('adds no end time for a self-exclusion', async () => {
    const account = await newAccount();
    const lock = await admin.post(`/compliance/players/${account.userId}/self-exclusion`, {
      userId: account.userId,
      isPermanent: true,
      reason: 'e2e self-exclusion',
      confirm: true,
    });
    expect(lock.status).toBe(200);

    const res = await login(account.email);
    const body = await readJson(res);

    expect(res.status).toBe(403);
    expect(body.data).toEqual({ code: 'RG_BLOCKED' });
  });
});

describe('the withdrawal availability a player reads before submitting', () => {
  it('is open for a player with no restriction', async () => {
    const account = await newAccount();

    expect(await availability(account.client)).toEqual({ status: 'open' });
  });

  it('is locked while the withdrawal lock tag is active and shows no admin detail', async () => {
    const locked = await newAccount();
    const other = await newAccount();
    await assignTag(
      admin,
      locked.playerId,
      WITHDRAWAL_LOCK_TAG,
      'internal reason that stays private',
    );

    const res = await locked.client.get('/wallet/withdrawal-availability');
    const body = await readJson(res);

    expect(res.status).toBe(200);
    expect(body).toEqual({ status: 'locked' });
    expect(await availability(other.client)).toEqual({ status: 'open' });
  });

  it('refuses a caller who is not signed in', async () => {
    const res = await e2e.app.app.request('/wallet/withdrawal-availability');

    expect(res.status).toBe(401);
  });
});
