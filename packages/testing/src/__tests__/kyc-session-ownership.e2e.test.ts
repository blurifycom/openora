import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, newPlayer, readJson, type E2e, type TestClient } from '../index.js';
import { TEST_KYC_WEBHOOK_SECRET, signTestKycWebhook } from './support/test-kyc-vendor-plugin.js';

let e2e: E2e;

beforeAll(async () => {
  process.env['KYC_WEBHOOK_SECRET'] = TEST_KYC_WEBHOOK_SECRET;
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-kyc-vendor',
        path: fileURLToPath(new URL('./support/test-kyc-vendor-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterAll(async () => {
  await closeE2e(e2e);
});

async function startKycSession(client: TestClient) {
  const res = await client.post('/compliance/kyc', { tier: 'basic', documents: [] });
  expect(res.status).toBe(200);
  return ((await readJson(res)) as { referenceId: string }).referenceId;
}

async function ownBasicStatus(client: TestClient): Promise<string | undefined> {
  const res = await client.get('/compliance/kyc/me');
  expect(res.status).toBe(200);
  const body = (await readJson(res)) as { basic?: { current?: { status?: unknown } } };
  const status = body.basic?.current?.status;
  return typeof status === 'string' ? status : undefined;
}

async function profileKycStatus(client: TestClient): Promise<string | null> {
  const res = await client.get('/profile');
  if (!res.ok) {
    return null;
  }
  return ((await readJson(res)) as { kycStatus: string }).kycStatus;
}

function deliverDecision(referenceId: string, status: string) {
  const rawBody = JSON.stringify({ referenceId, status });
  return e2e.app.app.request('/compliance/kyc/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-kyc-signature': signTestKycWebhook(rawBody) },
    body: rawBody,
  });
}

describe('KYC session ownership', () => {
  it('does not let a player complete a session issued to another player', async () => {
    const intruder = await newPlayer(e2e.app, 'kyc-intruder');
    const owner = await newPlayer(e2e.app, 'kyc-owner');
    const ownerSession = await startKycSession(owner.client);

    const attempt = await intruder.client.post('/compliance/kyc', {
      tier: 'basic',
      documents: [],
      referenceId: ownerSession,
      sessionId: ownerSession,
      userId: owner.userId,
    });
    expect(attempt.status).toBe(200);
    expect(((await readJson(attempt)) as { referenceId: string }).referenceId).not.toBe(
      ownerSession,
    );
    expect(await ownBasicStatus(intruder.client)).not.toBe('approved');

    expect((await deliverDecision(ownerSession, 'approved')).status).toBe(200);

    await vi.waitFor(
      async () => {
        expect(await ownBasicStatus(owner.client)).toBe('approved');
      },
      { timeout: 10_000, interval: 100 },
    );
    expect(await ownBasicStatus(intruder.client)).not.toBe('approved');
    expect(await profileKycStatus(intruder.client)).not.toBe('approved');
  });

  it('lets a player read only their own KYC status', async () => {
    const reader = await newPlayer(e2e.app, 'kyc-reader');
    const owner = await newPlayer(e2e.app, 'kyc-read-owner');
    await startKycSession(owner.client);
    expect(await ownBasicStatus(owner.client)).toBeDefined();

    const foreign = await reader.client.get(`/compliance/players/${owner.userId}/kyc`);
    expect(foreign.status).toBe(403);
    const body = await foreign.text();
    expect((JSON.parse(body) as { data?: { reason?: string } }).data?.reason).toBe(
      'admin_required',
    );
    expect(body).not.toContain(owner.email);
    expect(body).not.toContain('"approved"');

    expect(await ownBasicStatus(reader.client)).toBeUndefined();
  });
});
