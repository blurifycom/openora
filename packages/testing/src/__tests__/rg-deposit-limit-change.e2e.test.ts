import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, newPlayer, readJson, type E2e, type TestClient } from '../index.js';

type LimitView = {
  type: string;
  amount: string;
  pendingAmount: string | null;
  pendingKind: string | null;
  pendingStatus: string | null;
  pendingEffectiveAt: string | null;
};

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-exchange-rate-provider',
        path: fileURLToPath(new URL('../test-exchange-rate-provider-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterAll(async () => {
  await closeE2e(e2e);
});

const putDepositLimit = (client: TestClient, amount: string) =>
  client.put('/compliance/limits', {
    type: 'deposit',
    period: 'daily',
    amount,
    minutes: null,
    currency: 'USD',
  });

async function depositLimit(client: TestClient): Promise<LimitView> {
  const res = await client.get('/compliance/limits');
  expect(res.status).toBe(200);
  const limit = ((await readJson(res)) as LimitView[]).find((entry) => entry.type === 'deposit');
  if (!limit) {
    throw new Error('no deposit limit reported');
  }
  return limit;
}

describe('player deposit limit changes', () => {
  it('applies a lower limit at once', async () => {
    const { client } = await newPlayer(e2e.app, 'rg-deposit-lower');
    expect((await putDepositLimit(client, '100.00')).status).toBe(200);

    const lowered = await putDepositLimit(client, '50.00');
    expect(lowered.status).toBe(200);
    expect(((await readJson(lowered)) as LimitView).amount).toBe('50.000000000000000000');

    const limit = await depositLimit(client);
    expect(limit.amount).toBe('50.000000000000000000');
    expect(limit.pendingKind).toBeNull();
    expect(limit.pendingStatus).toBeNull();
  });

  it('parks a raise behind the cool-down and a repeated raise does not bring it forward', async () => {
    const { client } = await newPlayer(e2e.app, 'rg-deposit-raise');
    expect((await putDepositLimit(client, '100.00')).status).toBe(200);

    const raised = await putDepositLimit(client, '500.00');
    expect(raised.status).toBe(200);
    const body = (await readJson(raised)) as LimitView;
    expect(body.amount).toBe('100.000000000000000000');
    expect(body.pendingAmount).toBe('500.000000000000000000');
    expect(body.pendingStatus).toBe('waiting');
    const firstActivation = Date.parse(body.pendingEffectiveAt ?? '');
    const hours = (firstActivation - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23);
    expect(hours).toBeLessThanOrEqual(24.1);

    const repeated = await putDepositLimit(client, '500.00');
    expect(repeated.status).toBe(200);
    const repeatedBody = (await readJson(repeated)) as LimitView;
    expect(repeatedBody.amount).toBe('100.000000000000000000');
    expect(repeatedBody.pendingStatus).toBe('waiting');
    expect(Date.parse(repeatedBody.pendingEffectiveAt ?? '')).toBeGreaterThanOrEqual(
      firstActivation,
    );

    expect((await depositLimit(client)).amount).toBe('100.000000000000000000');
  });
});
