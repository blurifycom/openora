import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LimitViewSchema } from '@openora/core/compliance/contract';
import { WalletBalanceSchema } from '@openora/core/wallet/contract';
import { moneyEquals } from '@openora/core/server';
import {
  bootE2e,
  closeE2e,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(() => closeE2e(e2e));

const depositRequest = (client: TestClient, amount: string) =>
  client.post('/wallet/deposit', { amount, currency: 'USD', idempotencyKey: randomUUID() });

async function depositLimitUsed(client: TestClient): Promise<string> {
  const res = await client.get('/compliance/limits');
  expect(res.status).toBe(200);
  const view = LimitViewSchema.array()
    .parse(await res.json())
    .find((item) => item.type === 'deposit');
  if (!view?.used) {
    throw new Error('no deposit limit usage');
  }
  return view.used;
}

async function usdBalance(client: TestClient): Promise<string> {
  const res = await client.get('/wallet/balance');
  expect(res.status).toBe(200);
  return WalletBalanceSchema.parse(await res.json()).balance;
}

describe('a deposit over the player deposit limit', () => {
  it('is refused and leaves the balance and the used amount unchanged', async () => {
    const player = await registerEligiblePlayer(e2e, 'deposit-limit');

    const set = await player.client.put('/compliance/limits', {
      type: 'deposit',
      amount: '100',
      minutes: null,
      currency: 'USD',
      period: 'daily',
    });
    expect(set.status, await set.clone().text()).toBe(200);

    const first = await depositRequest(player.client, '60');
    expect(first.status, await first.clone().text()).toBe(200);
    const usedBefore = await depositLimitUsed(player.client);
    expect(moneyEquals(usedBefore, '60')).toBe(true);
    const balanceBefore = await usdBalance(player.client);
    expect(moneyEquals(balanceBefore, '60')).toBe(true);

    const second = await depositRequest(player.client, '60');
    expect(second.status).toBe(409);
    expect(await readJson(second)).toMatchObject({ code: 'CONFLICT' });

    expect(await depositLimitUsed(player.client)).toBe(usedBefore);
    expect(await usdBalance(player.client)).toBe(balanceBefore);
  });
});
