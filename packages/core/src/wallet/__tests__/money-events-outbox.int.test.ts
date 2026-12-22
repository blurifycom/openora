import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  eventOutbox,
  moneyEquals,
  createOutboxRelay,
  createRedisStreamsBroker,
} from '@openora/core/server';
import { createCasinoLedger, seedCasinoRound } from '../../testing/casino-ledger-harness.js';
import { seedPlayerWithUser } from '../../testing/seed-player.js';
import { walletWorld } from '../../testing/wallet-flow-harness.js';
import { walletBalanceChannel } from '../router/index.js';
import {
  createTestDb,
  createTestRedis,
  type TestDb,
  type TestRedis,
} from '../../testing/real-infra.js';

const topic = 'wallet.balance.changed';
const stream = `oss:evt:${topic}`;
let db: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  db = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([db?.drop(), redis?.quit()]);
});

it('publishes a committed balance change exactly once and leaves no trace of a rolled-back bet', async () => {
  const { base, balance, moves } = await seedCasinoRound(db, '100');
  const broker = createRedisStreamsBroker(redis.client, { serviceName: 'test-wallet-relay' });
  const relay = createOutboxRelay(db.drizzle.db, broker);
  const { api, events } = createCasinoLedger(db, { broker });
  const bet = { ...base, amount: '10', providerRefId: randomUUID() };
  const balanceEvents = () =>
    db.drizzle.db
      .select()
      .from(eventOutbox)
      .where(
        and(eq(eventOutbox.topic, topic), sql`${eventOutbox.payload}->>'userId' = ${base.userId}`),
      );
  let fail = true;
  events.tapTransactional(async (_tx, event) => {
    if (fail && event.topic === topic) {
      throw new Error('Rollback after recording the balance event');
    }
  });

  try {
    await expect(api.bet(bet)).rejects.toThrow('Rollback after recording the balance event');
    expect(await balanceEvents()).toEqual([]);
    expect(await moves()).toEqual([]);
    expect(moneyEquals((await balance()) ?? '0', '100')).toBe(true);
    expect(await relay.drainOnce()).toBe(0);

    fail = false;
    expect(await api.bet(bet)).toMatchObject({ status: 'applied' });
    const rows = await balanceEvents();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row?.publishedAt).toBeNull();
    expect(moneyEquals((await balance()) ?? '0', '90')).toBe(true);

    const published = async () =>
      (await redis.client.xRange(stream, '-', '+')).filter(({ message }) =>
        message.data?.includes(base.userId),
      );
    expect(await published()).toEqual([]);
    expect(await relay.drainOnce()).toBeGreaterThan(0);
    expect(await relay.drainOnce()).toBe(0);
    const messages = await published();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.message.data).toContain(row?.eventId);
    expect((await balanceEvents())[0]?.publishedAt).toBeInstanceOf(Date);
    expect(await moves()).toHaveLength(1);
  } finally {
    await broker.close();
  }
});

it('streams only the signed-in player’s balance changes', async () => {
  const world = walletWorld(db, redis);
  const players = await Promise.all([seedPlayerWithUser(db), seedPlayerWithUser(db)]);
  const channels = players.map(({ account }) => walletBalanceChannel(account.id));
  const signal = AbortSignal.timeout(10_000);
  const streams = await Promise.all(
    players.map(({ account }) => world.client(account.id).streamBalance(undefined, { signal })),
  );

  const received = Promise.all(streams.map((updates) => updates.next()));
  const updates = [
    { eventId: randomUUID(), currency: 'USD', reason: 'gameplay' },
    { eventId: randomUUID(), currency: 'EUR', reason: 'deposit' },
  ];
  try {
    await expect
      .poll(
        async () =>
          (await redis.client.pubSubChannels(`*${world.namespace}:wallet:balance:*`)).length,
      )
      .toBe(2);
    for (const [index, channel] of channels.entries()) {
      await world.realtime.publish(channel, updates[index]);
    }
    expect((await received).map(({ value }) => value)).toEqual(updates);
  } finally {
    await Promise.all(streams.map((updates) => updates.return?.()));
  }
});
