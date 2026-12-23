import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeRateLimitKey,
  ON_RAMP_WEBHOOK_VERIFIER,
  PAYMENT_WEBHOOK_VERIFIER,
  RATE_LIMIT_KEYS,
  RATE_LIMITER,
  SWAP_WEBHOOK_VERIFIER,
} from '@openora/core/contracts';
import { signTestOnRampWebhook, TEST_ON_RAMP_SIGNATURE_HEADER } from '../test-on-ramp-plugin.js';
import {
  signTestPaymentWebhook,
  TEST_PAYMENT_SIGNATURE_HEADER,
} from '../test-payment-webhook-plugin.js';
import {
  SWAP_VENDOR_SIGNATURE_HEADER,
  signSwapWebhook,
} from './support/test-swap-vendor-plugin.js';
import { bootWalletE2e, closeWalletE2e, type WalletE2e } from './support/wallet.js';

const FAILURE_LIMIT = 120;
const BATCH = 20;

const plugin = (id: string, file: string) => ({
  id,
  path: fileURLToPath(new URL(file, import.meta.url)),
});

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([
    plugin('testing-swap-vendor', './support/test-swap-vendor-plugin.ts'),
    plugin('testing-on-ramp', '../test-on-ramp-plugin.ts'),
  ]);
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

beforeEach(() =>
  e2e.app.container
    .get(RATE_LIMITER)
    .reset(makeRateLimitKey(RATE_LIMIT_KEYS.WALLET_WEBHOOK, 'unknown')),
);

const payment = {
  header: TEST_PAYMENT_SIGNATURE_HEADER,
  sign: signTestPaymentWebhook,
  body: () => ({ kind: 'withdrawal', externalId: randomUUID(), status: 'completed' }),
  verifier: () => e2e.app.container.get(PAYMENT_WEBHOOK_VERIFIER),
};

const hooks = [
  { path: '/wallet/webhook', ...payment },
  { path: '/wallet/webhook/default', ...payment },
  {
    path: '/wallet/swap/webhook',
    header: SWAP_VENDOR_SIGNATURE_HEADER,
    sign: signSwapWebhook,
    body: () => ({ kind: 'swap', externalId: randomUUID(), status: 'completed', toAmount: '1' }),
    verifier: () => e2e.app.container.get(SWAP_WEBHOOK_VERIFIER),
  },
  {
    path: '/wallet/on-ramp/webhook',
    header: TEST_ON_RAMP_SIGNATURE_HEADER,
    sign: signTestOnRampWebhook,
    body: () => ({ purchaseId: randomUUID(), externalId: randomUUID(), status: 'completed' }),
    verifier: () => e2e.app.container.get(ON_RAMP_WEBHOOK_VERIFIER),
  },
];

type Hook = (typeof hooks)[number];

const post = async (hook: Hook, signature?: string) => {
  const rawBody = JSON.stringify(hook.body());
  const res = await e2e.app.app.request(hook.path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [hook.header]: signature ?? hook.sign(rawBody),
    },
    body: rawBody,
  });
  return res.status;
};

const forge = (hook: Hook) => post(hook, '0'.repeat(64));

const statusesOf = async (count: number, send: () => Promise<number>) => {
  const seen = new Set<number>();
  for (let sent = 0; sent < count; sent += BATCH) {
    const batch = await Promise.all(Array.from({ length: Math.min(BATCH, count - sent) }, send));
    batch.forEach((status) => seen.add(status));
  }
  return [...seen];
};

describe.each(hooks)('POST $path', (hook) => {
  it('accepts more signed deliveries a minute from one address than the failure limit', async () => {
    expect(await statusesOf(FAILURE_LIMIT + BATCH, () => post(hook))).toEqual([200]);
    expect(await forge(hook)).toBe(401);
  });

  it('stops verifying an address that used up its failed signatures', async () => {
    expect(await statusesOf(FAILURE_LIMIT, () => forge(hook))).toEqual([401]);

    const verify = vi.spyOn(hook.verifier(), 'verify');
    try {
      expect(await forge(hook)).toBe(429);
      expect(verify).not.toHaveBeenCalled();
    } finally {
      verify.mockRestore();
    }
  });
});

it('counts a delivery for an unknown provider as a failed one', async () => {
  const unknown = { path: `/wallet/webhook/${randomUUID()}`, ...payment };

  expect(await statusesOf(FAILURE_LIMIT, () => post(unknown))).toEqual([401]);
  expect(await post(unknown)).toBe(429);
});
