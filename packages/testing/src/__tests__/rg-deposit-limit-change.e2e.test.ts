import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LimitViewSchema, type LimitView } from '@openora/core/compliance/contract';
import { moneyEquals } from '@openora/core/server';
import {
  bootE2e,
  closeE2e,
  flushAudit,
  readJson,
  registerEligiblePlayer,
  type E2e,
} from '../index.js';

type Player = Awaited<ReturnType<typeof registerEligiblePlayer>>;

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(() => closeE2e(e2e));

const newPlayer = (prefix: string) => registerEligiblePlayer(e2e, prefix);

function presentAmount(amount: string | null): string {
  if (amount === null) {
    throw new Error('limit amount missing');
  }
  return amount;
}

const setDepositLimit = (player: Player, amount: string) =>
  player.client.put('/compliance/limits', {
    type: 'deposit',
    period: 'daily',
    amount,
    currency: 'USD',
    minutes: null,
  });

async function depositLimitView(player: Player): Promise<LimitView> {
  const res = await player.client.get('/compliance/limits');
  expect(res.status, await res.clone().text()).toBe(200);
  const view = LimitViewSchema.array()
    .parse(await res.json())
    .find((limit) => limit.type === 'deposit');
  expect(view).toBeDefined();
  return view as LimitView;
}

async function balanceOf(player: Player): Promise<string> {
  const res = await player.client.get('/wallet/balance');
  expect(res.status).toBe(200);
  return ((await readJson(res)) as { balance: string }).balance;
}

async function rgHistoryActions(player: Player): Promise<string[]> {
  const res = await player.client.get('/audit/me/rg-history?limit=50');
  expect(res.status).toBe(200);
  const body = (await readJson(res)) as { items: { action: string; type: string }[] };
  return body.items.filter((item) => item.type === 'deposit').map((item) => item.action);
}

describe('a deposit limit changed by the player', () => {
  it('applies a lowered limit at once, holds a raise for the cool-down, and audits each change', async () => {
    const player = await newPlayer('deposit-change');
    expect((await setDepositLimit(player, '150')).status).toBe(200);

    const lowered = await setDepositLimit(player, '100');
    expect(lowered.status, await lowered.clone().text()).toBe(200);
    expect(await readJson(lowered)).toMatchObject({ pendingKind: null });
    const afterLower = await depositLimitView(player);
    expect(moneyEquals(presentAmount(afterLower.amount), '100')).toBe(true);
    expect(afterLower.pendingStatus).toBeNull();

    const raised = await setDepositLimit(player, '500');
    expect(raised.status, await raised.clone().text()).toBe(200);
    expect(await readJson(raised)).toMatchObject({ pendingKind: 'increase' });
    const pending = await depositLimitView(player);
    expect(moneyEquals(presentAmount(pending.amount), '100')).toBe(true);
    expect(moneyEquals(presentAmount(pending.pendingAmount), '500')).toBe(true);
    expect(pending.pendingStatus).toBe('waiting');
    const hours = (Date.parse(pending.pendingEffectiveAt ?? '') - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23);

    await flushAudit(e2e.app);
    const actions = await rgHistoryActions(player);
    expect(actions.filter((action) => action === 'rg.limit.set')).toHaveLength(2);
    expect(actions).toContain('rg.limit.change_requested');
  });

  it('refuses a deposit over the lower limit while a raise waits out its cool-down', async () => {
    const player = await newPlayer('deposit-held');
    expect((await setDepositLimit(player, '100')).status).toBe(200);
    expect((await setDepositLimit(player, '500')).status).toBe(200);
    const before = await balanceOf(player);

    const deposit = await player.client.post('/wallet/deposit', {
      amount: '150',
      currency: 'USD',
      idempotencyKey: randomUUID(),
    });

    expect(deposit.status).toBe(409);
    expect(await readJson(deposit)).toMatchObject({
      data: { reason: 'deposit_limit_exceeded', limitType: 'deposit' },
    });
    expect(moneyEquals(await balanceOf(player), before)).toBe(true);
    expect(moneyEquals(presentAmount((await depositLimitView(player)).amount), '100')).toBe(true);
  });
});

const depositRequest = (player: Player, amount: string) =>
  player.client.post('/wallet/deposit', { amount, currency: 'USD', idempotencyKey: randomUUID() });

async function depositLimitUsed(player: Player): Promise<string> {
  const used = (await depositLimitView(player)).used;
  if (!used) {
    throw new Error('no deposit limit usage');
  }
  return used;
}

describe('a deposit over the player deposit limit', () => {
  it('is refused and leaves the balance and the used amount unchanged', async () => {
    const player = await newPlayer('deposit-limit');
    expect((await setDepositLimit(player, '100')).status).toBe(200);

    const first = await depositRequest(player, '60');
    expect(first.status, await first.clone().text()).toBe(200);
    const usedBefore = await depositLimitUsed(player);
    expect(moneyEquals(usedBefore, '60')).toBe(true);
    const balanceBefore = await balanceOf(player);
    expect(moneyEquals(balanceBefore, '60')).toBe(true);

    const second = await depositRequest(player, '60');
    expect(second.status).toBe(409);
    expect(await readJson(second)).toMatchObject({ code: 'CONFLICT' });

    expect(await depositLimitUsed(player)).toBe(usedBefore);
    expect(await balanceOf(player)).toBe(balanceBefore);
  });
});
