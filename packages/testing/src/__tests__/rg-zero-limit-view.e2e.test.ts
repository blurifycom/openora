import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LimitViewSchema } from '@openora/core/compliance/contract';
import { user } from '@openora/core/pam/schema/identity';
import { DRIZZLE } from '@openora/core/server';
import { ledgerPlayEligibility } from '@openora/core/wallet/schema';
import {
  bootE2e,
  closeE2e,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
} from '../index.js';

type Player = Awaited<ReturnType<typeof registerAndMaterializePlayer>>;

const POLL_MS = 100;
const POLL_TIMEOUT_MS = 30_000;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(() => closeE2e(e2e));

const dbOf = () => e2e.app.container.get(DRIZZLE).db;

async function eligibilityProjected(userId: string): Promise<boolean> {
  const [account] = await dbOf()
    .select({ version: user.playEligibilityVersion })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  const [projected] = await dbOf()
    .select({ version: ledgerPlayEligibility.version })
    .from(ledgerPlayEligibility)
    .where(eq(ledgerPlayEligibility.userId, userId))
    .limit(1);
  return account !== undefined && projected?.version === account.version;
}

async function newPlayer(): Promise<Player> {
  const player = await registerAndMaterializePlayer(e2e.app, {
    email: `${uniqueUsername('rg0')}@example.test`,
  });
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await eligibilityProjected(player.userId))) {
    if (Date.now() >= deadline) {
      throw new Error(`play eligibility not projected within ${POLL_TIMEOUT_MS}ms`);
    }
    await delay(POLL_MS);
  }
  return player;
}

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
