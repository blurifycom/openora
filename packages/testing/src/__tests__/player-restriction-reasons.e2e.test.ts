import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WITHDRAWAL_LOCK_TAG } from '@openora/core/contracts';
import { loadExtensions } from '@openora/core/server';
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

async function login(email: string): Promise<Response> {
  return e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
}

async function availability(client: TestClient): Promise<{ status: string }> {
  const res = await client.get('/wallet/withdrawal-availability');
  expect(res.status).toBe(200);
  return readJson(res);
}

beforeAll(async () => {
  const gate = {
    id: 'testing-kyc-gate',
    path: fileURLToPath(new URL('../test-kyc-gate-plugin.ts', import.meta.url)),
  };
  e2e = await bootE2e({ plugins: [...(await loadExtensions()), gate] });
  admin = await asAdmin(e2e.app.app);
});

afterAll(async () => {
  await closeE2e(e2e);
});

describe('a refused sign-in during a responsible-gambling block', () => {
  it('names the cooling-off period and when it ends', async () => {
    const account = await newAccount();
    const before = Date.now();
    const lock = await admin.post(`/compliance/players/${account.userId}/cooling-off`, {
      userId: account.userId,
      durationHours: COOLING_OFF_HOURS,
      reason: 'e2e cooling-off',
    });
    expect(lock.status).toBe(200);

    const res = await login(account.email);
    const body = await readJson(res);

    expect(res.status).toBe(403);
    expect(body.data).toMatchObject({ code: 'RG_BLOCKED', rgBlockKind: 'cooling_off' });
    const endsAt = Date.parse(body.data.rgBlockedUntil);
    expect(endsAt).toBeGreaterThanOrEqual(before + COOLING_OFF_HOURS * HOUR_MS);
    expect(endsAt).toBeLessThan(Date.now() + COOLING_OFF_HOURS * HOUR_MS + HOUR_MS);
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

  it('asks for verification while a verification request is open and returns to open once approved', async () => {
    const account = await newAccount();
    const request = await admin.post(`/compliance/players/${account.userId}/kyc/resubmit`, {
      userId: account.userId,
      tier: 'basic',
      reason: 'e2e verification request',
    });
    expect(request.status).toBe(200);

    expect(await availability(account.client)).toEqual({ status: 'verification_required' });

    const approve = await admin.post(`/compliance/players/${account.userId}/kyc/override`, {
      userId: account.userId,
      tier: 'basic',
      status: 'approved',
      reason: 'e2e approval',
    });
    expect(approve.status).toBe(200);
    expect(await availability(account.client)).toEqual({ status: 'open' });
  });

  it('refuses a caller who is not signed in', async () => {
    const res = await e2e.app.app.request('/wallet/withdrawal-availability');

    expect(res.status).toBe(401);
  });
});
