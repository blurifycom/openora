import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { userLimit } from '@openora/core/compliance/schema';
import type { MyRgHistoryEntry } from '@openora/core/audit/contract';
import {
  bootE2e,
  closeE2e,
  flushAudit,
  newPlayer,
  readJson,
  type E2e,
  type TestClient,
} from '../index.js';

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

async function setLimit(client: TestClient, type: string, amount: string, currency = 'USD') {
  const res = await client.put('/compliance/limits', {
    type,
    period: 'daily',
    amount,
    minutes: null,
    currency,
  });
  expect(res.status).toBe(200);
  return (await readJson(res)) as { id: string; pendingKind: string | null };
}

async function skipCooldown(limitId: string) {
  await e2e.app.container
    .get(DRIZZLE)
    .db.update(userLimit)
    .set({ pendingEffectiveAt: sql`now() - interval '1 minute'` })
    .where(eq(userLimit.id, limitId));
}

async function confirm(client: TestClient, limitId: string) {
  const res = await client.post(`/compliance/limits/${limitId}/pending/confirm`);
  expect(res.status).toBe(200);
}

async function history(client: TestClient) {
  const res = await client.get('/audit/me/rg-history?limit=50');
  expect(res.status).toBe(200);
  return (await readJson(res)) as { items: MyRgHistoryEntry[]; total: number };
}

const brief = ({
  action,
  type,
  kind,
  previousAmount,
  newAmount,
  currency,
  previousCurrency,
}: MyRgHistoryEntry) => ({
  action,
  type,
  kind,
  previousAmount: previousAmount === null ? null : Number(previousAmount),
  newAmount: newAmount === null ? null : Number(newAmount),
  currency,
  previousCurrency,
});

describe('player limit history', () => {
  it('shows a confirmed raise as one row and every amount with its currency', async () => {
    const { client } = await newPlayer(e2e.app, 'rg-history');

    const deposit = await setLimit(client, 'deposit', '100');
    expect((await setLimit(client, 'deposit', '150')).pendingKind).toBe('increase');
    await skipCooldown(deposit.id);
    await confirm(client, deposit.id);

    const loss = await setLimit(client, 'loss', '50');
    expect((await client.del(`/compliance/limits/${loss.id}`)).status).toBe(200);
    await skipCooldown(loss.id);
    await confirm(client, loss.id);

    const expected = [
      {
        action: 'rg.limit.change_confirmed',
        type: 'loss',
        kind: 'removal',
        previousAmount: 50,
        newAmount: null,
        previousCurrency: 'USD',
      },
      {
        action: 'rg.limit.change_requested',
        type: 'loss',
        kind: 'removal',
        previousAmount: 50,
        newAmount: null,
        previousCurrency: 'USD',
      },
      {
        action: 'rg.limit.set',
        type: 'loss',
        kind: null,
        previousAmount: null,
        newAmount: 50,
        previousCurrency: null,
      },
      {
        action: 'rg.limit.set',
        type: 'deposit',
        kind: null,
        previousAmount: 100,
        newAmount: 150,
        previousCurrency: 'USD',
      },
      {
        action: 'rg.limit.change_requested',
        type: 'deposit',
        kind: 'increase',
        previousAmount: 100,
        newAmount: 150,
        previousCurrency: 'USD',
      },
      {
        action: 'rg.limit.set',
        type: 'deposit',
        kind: null,
        previousAmount: null,
        newAmount: 100,
        previousCurrency: null,
      },
    ].map((row) => ({ ...row, currency: 'USD' }));

    const queued = await history(client);
    expect(queued.items.map(brief)).toEqual(expected);
    expect(queued.total).toBe(expected.length);

    await flushAudit(e2e.app);
    const chained = await history(client);
    expect(chained.items.map(brief)).toEqual(expected);
    expect(chained.total).toBe(expected.length);
  });

  it('keeps the previous currency apart when a limit changes currency', async () => {
    const { client } = await newPlayer(e2e.app, 'rg-history-fx');

    const deposit = await setLimit(client, 'deposit', '100', 'USD');
    expect((await setLimit(client, 'deposit', '150', 'EUR')).pendingKind).toBe('increase');
    await skipCooldown(deposit.id);
    await confirm(client, deposit.id);

    const expected = [
      {
        action: 'rg.limit.set',
        type: 'deposit',
        kind: null,
        previousAmount: 100,
        newAmount: 150,
        currency: 'EUR',
        previousCurrency: 'USD',
      },
      {
        action: 'rg.limit.change_requested',
        type: 'deposit',
        kind: 'increase',
        previousAmount: 100,
        newAmount: 150,
        currency: 'EUR',
        previousCurrency: 'USD',
      },
      {
        action: 'rg.limit.set',
        type: 'deposit',
        kind: null,
        previousAmount: null,
        newAmount: 100,
        currency: 'USD',
        previousCurrency: null,
      },
    ];

    expect((await history(client)).items.map(brief)).toEqual(expected);
    await flushAudit(e2e.app);
    expect((await history(client)).items.map(brief)).toEqual(expected);
  });

  it('refuses an anonymous read', async () => {
    const res = await e2e.app.app.request('/audit/me/rg-history');
    expect(res.status).toBe(401);
  });
});
