import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { type KycResult, KycStatusSchema } from '@openora/core/contracts';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, registerAndMaterializePlayer, type E2e } from '../index.js';
import {
  kycAdapterState,
  signTestKycWebhook,
  TEST_KYC_SIGNATURE_HEADER,
} from '../test-kyc-adapter-plugin.js';

const SUBMISSION = {
  tier: 'basic',
  documents: [{ type: 'passport', frontUrl: 'https://kyc.e2e.test/front.png' }],
};
const KycStandingSchema = z.object({
  basic: z.object({ current: z.object({ status: KycStatusSchema }).nullable() }),
});
const WAIT = { timeout: 20_000, interval: 50 };

let e2e: E2e;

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

function deliverKycWebhook(decision: KycResult, signature?: string) {
  const rawBody = JSON.stringify(decision);
  return e2e.app.app.request('/compliance/kyc/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [TEST_KYC_SIGNATURE_HEADER]: signature ?? signTestKycWebhook(rawBody),
    },
    body: rawBody,
  });
}

async function submitWhileVendorDecides(signature?: string) {
  const { client, userId } = await registerAndMaterializePlayer(e2e.app, {
    email: `kyc-early-${randomUUID()}@e2e.test`,
  });
  const referenceId = `e2e-${userId}-basic`;
  kycAdapterState.submitResult = { status: 'pending' };
  const vendor = holdVendorAnswer();
  const submitted = client.post('/compliance/kyc', SUBMISSION);
  await vendor.called;
  const webhook = await deliverKycWebhook(
    { referenceId, status: 'approved', tier: 'basic' },
    signature,
  );
  const finishSubmission = async () => {
    vendor.release();
    expect((await submitted).status).toBe(200);
  };
  const basicStatus = async () => {
    const res = await client.get('/compliance/kyc/me');
    expect(res.status).toBe(200);
    return KycStandingSchema.parse(await res.json()).basic.current?.status;
  };
  return { referenceId, webhook, finishSubmission, basicStatus };
}

it('applies a decision whose webhook arrives before the submission is recorded', async () => {
  const early = await submitWhileVendorDecides();
  expect(early.webhook.status).toBe(200);
  await vi.waitFor(
    () => expect(kycAdapterState.resolvedReferences).toContain(early.referenceId),
    WAIT,
  );

  await early.finishSubmission();

  await vi.waitFor(async () => expect(await early.basicStatus()).toBe('approved'), WAIT);
});

it('leaves the submission pending when the early webhook is forged', async () => {
  const early = await submitWhileVendorDecides(signTestKycWebhook('another body'));
  expect(early.webhook.status).toBe(401);

  await early.finishSubmission();

  expect(await early.basicStatus()).toBe('pending');
  expect(kycAdapterState.resolvedReferences).toEqual([]);
});
