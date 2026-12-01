import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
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
  e2e = await bootE2e();
});

afterAll(async () => {
  await closeE2e(e2e);
});

async function setLimit(client: TestClient, type: string, amount: string) {
  const res = await client.put('/compliance/limits', {
    type,
    period: 'daily',
    amount,
    minutes: null,
    currency: 'USD',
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

const brief = ({ action, type, kind, newAmount, currency }: MyRgHistoryEntry) => ({
  action,
  type,
  kind,
  newAmount: newAmount === null ? null : Number(newAmount),
  currency,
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
      { action: 'rg.limit.change_confirmed', type: 'loss', kind: 'removal', newAmount: null },
      { action: 'rg.limit.change_requested', type: 'loss', kind: 'removal', newAmount: null },
      { action: 'rg.limit.set', type: 'loss', kind: null, newAmount: 50 },
      { action: 'rg.limit.set', type: 'deposit', kind: null, newAmount: 150 },
      { action: 'rg.limit.change_requested', type: 'deposit', kind: 'increase', newAmount: 150 },
      { action: 'rg.limit.set', type: 'deposit', kind: null, newAmount: 100 },
    ].map((row) => ({ ...row, currency: 'USD' }));

    const queued = await history(client);
    expect(queued.items.map(brief)).toEqual(expected);
    expect(queued.total).toBe(expected.length);

    await flushAudit(e2e.app);
    const chained = await history(client);
    expect(chained.items.map(brief)).toEqual(expected);
    expect(chained.total).toBe(expected.length);
  });

  it('refuses an anonymous read', async () => {
    const res = await e2e.app.app.request('/audit/me/rg-history');
    expect(res.status).toBe(401);
  });
});
