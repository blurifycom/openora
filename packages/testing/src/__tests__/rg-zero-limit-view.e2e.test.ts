import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LimitViewSchema } from '@openora/core/compliance/contract';
import { moneyEquals } from '@openora/core/server';
import { bootE2e, closeE2e, readJson, registerEligiblePlayer, type E2e } from '../index.js';

type Player = Awaited<ReturnType<typeof registerEligiblePlayer>>;

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(() => closeE2e(e2e));

const newPlayer = (): Promise<Player> => registerEligiblePlayer(e2e, 'rg0');

async function limitView(player: Player, type: string) {
  const res = await player.client.get('/compliance/limits');
  expect(res.status, await res.clone().text()).toBe(200);
  const views = LimitViewSchema.array().parse(await res.json());
  return views.find((view) => view.type === type);
}

const setLimit = (player: Player, type: string, amount: string) =>
  player.client.put('/compliance/limits', {
    type,
    amount,
    minutes: null,
    currency: 'USD',
    period: 'daily',
  });

describe('player limit view for a money limit of 0', () => {
  it('reports a deposit limit of 0 as reached once the player has deposited', async () => {
    const player = await newPlayer();
    const deposit = await player.client.post('/wallet/deposit', {
      amount: '10',
      currency: 'USD',
      idempotencyKey: randomUUID(),
    });
    expect(deposit.status, await deposit.clone().text()).toBe(200);

    const set = await setLimit(player, 'deposit', '0');
    expect(set.status, await set.clone().text()).toBe(200);

    const view = await limitView(player, 'deposit');
    expect(Number(view?.amount)).toBe(0);
    expect(Number(view?.used)).toBeGreaterThan(0);
    expect(Number(view?.remaining)).toBe(0);
    expect(view?.pct).toBe(100);
  });

  it('reports a loss limit of 0 with no play as unused', async () => {
    const player = await newPlayer();

    const set = await setLimit(player, 'loss', '0');
    expect(set.status, await set.clone().text()).toBe(200);

    const view = await limitView(player, 'loss');
    expect(Number(view?.amount)).toBe(0);
    expect(view?.pct).toBe(0);
  });
});

describe('a raise from a deposit limit of 0', () => {
  it('is held as pending while the reached usage still reads 100%', async () => {
    const player = await newPlayer();
    const deposit = await player.client.post('/wallet/deposit', {
      amount: '10',
      currency: 'USD',
      idempotencyKey: randomUUID(),
    });
    expect(deposit.status, await deposit.clone().text()).toBe(200);
    expect((await setLimit(player, 'deposit', '0')).status).toBe(200);

    const raised = await setLimit(player, 'deposit', '50');
    expect(raised.status, await raised.clone().text()).toBe(200);
    expect(await readJson(raised)).toMatchObject({ pendingKind: 'increase' });

    const view = await limitView(player, 'deposit');
    expect(moneyEquals(String(view?.amount), '0')).toBe(true);
    expect(moneyEquals(String(view?.pendingAmount), '50')).toBe(true);
    expect(view?.pendingStatus).toBe('waiting');
    expect(view?.pct).toBe(100);
  });
});
