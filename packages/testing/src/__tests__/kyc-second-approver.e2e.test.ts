import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  readJson,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

const MAX_BULK_USERS = 100;

type KycSummary = { basic: { current: { status: string } | null; history: unknown[] } };
type Refusal = { message: string; data: { reason: string } };

async function newPlayer(e2e: E2e) {
  return registerAndMaterializePlayer(e2e.app, { email: `kyc-second-${randomUUID()}@e2e.test` });
}

async function basicKyc(client: TestClient) {
  const res = await client.get('/compliance/kyc/me');
  expect(res.status).toBe(200);
  return ((await readJson(res)) as KycSummary).basic;
}

function override(client: TestClient, userId: string, status: string) {
  return client.post(`/compliance/players/${userId}/kyc/override`, {
    tier: 'basic',
    status,
    reason: 'staff review',
  });
}

function bulkApprove(client: TestClient, userIds: string[]) {
  return client.post('/compliance/kyc/bulk-approve', {
    userIds,
    tier: 'basic',
    reason: 'staff review',
  });
}

async function expectSecondApproverRefusal(res: Response) {
  expect(res.status, await res.clone().text()).toBe(403);
  const refusal = (await readJson(res)) as Refusal;
  expect(refusal.data).toEqual({ reason: 'second_approver_required' });
  expect(refusal.message).toMatch(/request and approve flow/);
}

describe('direct KYC approval with kyc.refuseDirectApproval on', () => {
  let e2e: E2e;
  let admin: TestClient;

  beforeAll(async () => {
    e2e = await bootE2e({
      plugins: [
        ...(await loadExtensions()),
        {
          id: 'testing-kyc-second-approver-config',
          path: fileURLToPath(
            new URL('../test-kyc-second-approver-config-plugin.ts', import.meta.url),
          ),
        },
      ],
    });
    admin = await asAdmin(e2e.app.app);
  }, 120_000);

  afterAll(() => closeE2e(e2e));

  it('refuses an approval by one admin and leaves the player as they were', async () => {
    const account = await newPlayer(e2e);

    await expectSecondApproverRefusal(await override(admin, account.userId, 'approved'));

    expect(await basicKyc(account.client)).toMatchObject({ current: null, history: [] });
  });

  it('refuses a bulk approval and changes no player in it', async () => {
    const accounts = [await newPlayer(e2e), await newPlayer(e2e)];

    await expectSecondApproverRefusal(
      await bulkApprove(
        admin,
        accounts.map(({ userId }) => userId),
      ),
    );

    for (const { client } of accounts) {
      expect(await basicKyc(client)).toMatchObject({ current: null, history: [] });
    }
  });

  it.each(['rejected', 'pending', 'resubmission_requested'])(
    'still lets one admin set %s',
    async (status) => {
      const account = await newPlayer(e2e);

      const res = await override(admin, account.userId, status);

      expect(res.status, await res.clone().text()).toBe(200);
      expect((await basicKyc(account.client)).current?.status).toBe(status);
    },
  );

  it('answers a player with the admin refusal, not with the approval flow', async () => {
    const account = await newPlayer(e2e);

    const res = await override(account.client, account.userId, 'approved');

    expect(res.status).toBe(403);
    expect(((await readJson(res)) as Refusal).data.reason).not.toBe('second_approver_required');
  });
});

describe('direct KYC approval by default', () => {
  let e2e: E2e;
  let admin: TestClient;

  beforeAll(async () => {
    e2e = await bootE2e({ plugins: await loadExtensions() });
    admin = await asAdmin(e2e.app.app);
  }, 120_000);

  afterAll(() => closeE2e(e2e));

  it('lets one admin approve one player or many', async () => {
    const [single, bulk] = [await newPlayer(e2e), await newPlayer(e2e)];

    expect((await override(admin, single.userId, 'approved')).status).toBe(200);
    const res = await bulkApprove(admin, [bulk.userId]);

    expect(res.status, await res.clone().text()).toBe(200);
    expect(await readJson(res)).toEqual({
      results: [{ userId: bulk.userId, success: true, error: null }],
    });
    for (const { client } of [single, bulk]) {
      expect((await basicKyc(client)).current?.status).toBe('approved');
    }
  });

  it('refuses a bulk call over the player cap', async () => {
    const userIds = Array.from({ length: MAX_BULK_USERS + 1 }, () => randomUUID());

    expect((await bulkApprove(admin, userIds)).status).toBe(400);
  });
});
