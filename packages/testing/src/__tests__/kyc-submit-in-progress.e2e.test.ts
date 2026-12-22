import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';
import { kycAdapterState } from '../test-kyc-adapter-plugin.js';

const SUBMISSION = {
  tier: 'basic',
  documents: [{ type: 'passport', frontUrl: 'https://kyc.e2e.test/front.png' }],
};

let e2e: E2e;
let admin: TestClient;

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
  admin = await asAdmin(e2e.app.app);
});

beforeEach(() => {
  kycAdapterState.reset();
});

afterAll(async () => {
  await closeE2e(e2e);
});

function holdVendorAnswer() {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const called = new Promise<void>((markCalled) => {
    kycAdapterState.beforeAnswer = () => {
      markCalled();
      return released;
    };
  });
  return { called, release };
}

it('refuses a second submission and a staff resubmission with 409 until the vendor answers', async () => {
  const { client, userId } = await registerAndMaterializePlayer(e2e.app, {
    email: `kyc-submit-${randomUUID()}@e2e.test`,
  });
  const vendor = holdVendorAnswer();
  const requestResubmission = () =>
    admin.post(`/compliance/players/${userId}/kyc/resubmit`, {
      tier: 'basic',
      reason: 'blurred document',
    });
  const first = client.post('/compliance/kyc', SUBMISSION);
  await vendor.called;

  try {
    const second = await client.post('/compliance/kyc', SUBMISSION);
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({
      message:
        'A verification of this tier is in progress and must be closed before a new one can start',
    });
    expect((await requestResubmission()).status).toBe(409);
  } finally {
    vendor.release();
  }

  expect((await first).status).toBe(200);
  expect((await requestResubmission()).status).toBe(200);
});
