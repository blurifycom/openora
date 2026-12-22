import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { player } from '@openora/core/pam/schema/profile';
import { bootE2e, closeE2e, eventually, registerAndMaterializePlayer, type E2e } from '../index.js';
import { kycAdapterState } from '../test-kyc-adapter-plugin.js';

const UNDERAGE = `${new Date().getUTCFullYear() - 10}-01-01`;
const SUBMISSION = {
  tier: 'basic',
  documents: [{ type: 'passport', frontUrl: 'https://kyc.e2e.test/front.png' }],
};

let e2e: E2e;
const db = () => e2e.app.container.get(DRIZZLE).db;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-kyc-adapter',
        path: fileURLToPath(new URL('../test-kyc-adapter-plugin.ts', import.meta.url)),
      },
    ],
  });
});

beforeEach(() => {
  kycAdapterState.reset();
});

afterAll(async () => {
  await closeE2e(e2e);
});

const newPlayer = () =>
  registerAndMaterializePlayer(e2e.app, { email: `kyc-claim-${randomUUID()}@e2e.test` });

function holdVendor() {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const called = new Promise<void>((markCalled) => {
    kycAdapterState.beforeAnswer = () => {
      calls += 1;
      if (calls === 1) {
        markCalled();
        return released;
      }
      return Promise.resolve();
    };
  });
  return { called, release, calls: () => calls };
}

const accountStatus = async (userId: string) => {
  const [row] = await db().select().from(player).where(eq(player.userId, userId));
  return row;
};

it('rejects a submission without a session', async () => {
  const res = await e2e.app.app.request('/compliance/kyc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(SUBMISSION),
  });
  expect(res.status).toBe(401);
});

it('answers 404 to a submission of an account without a player', async () => {
  const account = await newPlayer();
  await db().delete(player).where(eq(player.userId, account.userId));
  const res = await account.client.post('/compliance/kyc', SUBMISSION);
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ code: 'NOT_FOUND' });
});

it('calls the vendor once for a double submit and does not block another player', async () => {
  const first = await newPlayer();
  const other = await newPlayer();
  const vendor = holdVendor();
  const held = first.client.post('/compliance/kyc', SUBMISSION);
  await vendor.called;
  try {
    expect((await first.client.post('/compliance/kyc', SUBMISSION)).status).toBe(409);
    expect(vendor.calls()).toBe(1);
    expect((await other.client.post('/compliance/kyc', SUBMISSION)).status).toBe(200);
    expect(vendor.calls()).toBe(2);
  } finally {
    vendor.release();
  }
  expect((await held).status).toBe(200);
});

it('frees the claim when the vendor fails', async () => {
  const account = await newPlayer();
  kycAdapterState.beforeAnswer = () => Promise.reject(new Error('vendor down'));
  const failed = await account.client.post('/compliance/kyc', SUBMISSION);
  expect(failed.status).toBeGreaterThanOrEqual(500);
  kycAdapterState.reset();
  const retry = await account.client.post('/compliance/kyc', SUBMISSION);
  expect(retry.status).toBe(200);
});

it('rejects and suspends on an underage submission, ending the session', async () => {
  const account = await newPlayer();
  kycAdapterState.result = { status: 'approved', dateOfBirth: UNDERAGE };
  expect((await account.client.post('/compliance/kyc', SUBMISSION)).status).toBe(200);
  await eventually(async () => (await account.client.get('/compliance/kyc/me')).status === 401);
  const row = await accountStatus(account.userId);
  expect(row?.kycStatus).toBe('rejected');
});
