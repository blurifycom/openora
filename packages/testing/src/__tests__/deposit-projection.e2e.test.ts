import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DRIZZLE, eventOutbox } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import { promoStreakMilestoneGrant } from '@openora/core/promo/schema/gamification';
import { ledgerPlayEligibility, ledgerProjectionHeartbeat } from '@openora/core/wallet/schema';
import {
  bootE2e,
  closeE2e,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
} from '../index.js';

type Player = Awaited<ReturnType<typeof registerAndMaterializePlayer>>;

const LOCK_WAIT_MS = 6_000;
const POLL_MS = 100;
const POLL_TIMEOUT_MS = 30_000;
const PLAY_ELIGIBILITY_TOPIC = 'identity.play_eligibility.changed';
const PLAY_ELIGIBILITY_STREAM = `oss:evt:${PLAY_ELIGIBILITY_TOPIC}`;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function eventually(reached: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await reached())) {
    if (Date.now() >= deadline) {
      throw new Error(`condition not met within ${POLL_TIMEOUT_MS}ms`);
    }
    await delay(POLL_MS);
  }
}

async function bootWith(env: Record<string, string>): Promise<E2e> {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    return await bootE2e();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

const dbOf = (e2e: E2e) => e2e.app.container.get(DRIZZLE).db;

async function streamConsumed(e2e: E2e): Promise<boolean> {
  const redis = createClient({ url: e2e.app.redisUrl });
  await redis.connect();
  try {
    const stream = await redis.xInfoStream(PLAY_ELIGIBILITY_STREAM);
    const groups = await redis.xInfoGroups(PLAY_ELIGIBILITY_STREAM);
    return (
      groups.length > 0 &&
      groups.every(
        (group) =>
          group.pending === 0 &&
          String(group['last-delivered-id']) === String(stream['last-generated-id']),
      )
    );
  } finally {
    redis.destroy();
  }
}

async function projectionCaughtUp(e2e: E2e, userId: string): Promise<boolean> {
  const [account] = await dbOf(e2e)
    .select({ version: user.playEligibilityVersion })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  const [projected] = await dbOf(e2e)
    .select({ version: ledgerPlayEligibility.version })
    .from(ledgerPlayEligibility)
    .where(eq(ledgerPlayEligibility.userId, userId))
    .limit(1);
  const unrelayed = await dbOf(e2e)
    .select({ eventId: eventOutbox.eventId })
    .from(eventOutbox)
    .where(
      and(
        eq(eventOutbox.topic, PLAY_ELIGIBILITY_TOPIC),
        sql`${eventOutbox.payload}->>'userId' = ${userId}`,
        isNull(eventOutbox.publishedAt),
      ),
    )
    .limit(1);
  return (
    account !== undefined &&
    projected?.version === account.version &&
    unrelayed.length === 0 &&
    (await streamConsumed(e2e))
  );
}

async function newPlayer(e2e: E2e): Promise<Player> {
  const player = await registerAndMaterializePlayer(e2e.app, {
    email: `${uniqueUsername('dep')}@example.test`,
  });
  await eventually(() => projectionCaughtUp(e2e, player.userId));
  return player;
}

const deposit = ({ client }: Player) =>
  client.post('/wallet/deposit', {
    amount: '10',
    currency: 'USD',
    idempotencyKey: randomUUID(),
  });

async function whileLocked<T>(
  e2e: E2e,
  lock: (
    tx: Parameters<Parameters<ReturnType<typeof dbOf>['transaction']>[0]>[0],
  ) => Promise<unknown>,
  act: () => Promise<T>,
): Promise<T | 'blocked'> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => undefined;
  const lockTaken = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = dbOf(e2e).transaction(async (tx) => {
    await lock(tx);
    locked();
    await released;
  });
  await lockTaken;
  const outcome = act();
  const timer = new Promise<'blocked'>((resolve) =>
    setTimeout(() => resolve('blocked'), LOCK_WAIT_MS),
  );
  try {
    return await Promise.race([outcome, timer]);
  } finally {
    release();
    await holder;
    await outcome.catch(() => undefined);
  }
}

describe('a deposit reads the ledger play eligibility projection', () => {
  let e2e: E2e;

  beforeAll(async () => {
    e2e = await bootE2e();
  }, 120_000);

  afterAll(() => closeE2e(e2e));

  it('accepts a deposit from an eligible player', async () => {
    const player = await newPlayer(e2e);
    const res = await deposit(player);
    expect(res.status, await res.clone().text()).toBe(200);
  });

  it('refuses a deposit when the projection bars the player, whatever the account row says', async () => {
    const player = await newPlayer(e2e);
    await dbOf(e2e)
      .update(ledgerPlayEligibility)
      .set({ banned: true })
      .where(eq(ledgerPlayEligibility.userId, player.userId));

    const res = await deposit(player);

    expect(res.status).toBe(403);
  });

  it('refuses a deposit when the player has no projection row', async () => {
    const player = await newPlayer(e2e);
    await dbOf(e2e)
      .delete(ledgerPlayEligibility)
      .where(eq(ledgerPlayEligibility.userId, player.userId));

    const res = await deposit(player);

    expect(res.status).toBe(403);
  });

  it('never waits on the user or player row', async () => {
    const player = await newPlayer(e2e);

    const outcome = await whileLocked(
      e2e,
      async (tx) => {
        await tx.execute(sql`select 1 from "user" where id = ${player.userId} for update`);
        await tx.execute(sql`select 1 from player where user_id = ${player.userId} for update`);
      },
      () => deposit(player),
    );

    expect(outcome).not.toBe('blocked');
    expect(outcome === 'blocked' ? 0 : outcome.status).toBe(200);
  });
});

describe('a streak claim reads the ledger play eligibility projection', () => {
  let e2e: E2e;

  beforeAll(async () => {
    e2e = await bootE2e();
  }, 120_000);

  afterAll(() => closeE2e(e2e));

  it('never waits on the user or player row', async () => {
    const player = await newPlayer(e2e);
    const [milestone] = await dbOf(e2e)
      .insert(promoStreakMilestoneGrant)
      .values({
        userId: player.userId,
        day: 3,
        amount: '5',
        rolloverMultiplier: '1',
        claimExpiryDays: 7,
        expiresAt: sql`now() + interval '1 day'`,
      })
      .returning({ id: promoStreakMilestoneGrant.id });

    const outcome = await whileLocked(
      e2e,
      async (tx) => {
        await tx.execute(sql`select 1 from "user" where id = ${player.userId} for update`);
        await tx.execute(sql`select 1 from player where user_id = ${player.userId} for update`);
      },
      () => player.client.post('/promo/streaks/claim', { milestoneGrantId: milestone?.id }),
    );

    expect(outcome).not.toBe('blocked');
    expect(outcome === 'blocked' ? 0 : outcome.status).toBe(200);
  });
});

describe('a deposit while the money process is fed by a remote platform', () => {
  let e2e: E2e;

  beforeAll(async () => {
    e2e = await bootWith({ MONEY_PORTS_CALLERS: 'platform', LEDGER_PROJECTION_STALE_MS: '60000' });
  }, 120_000);

  afterAll(() => closeE2e(e2e));

  const beatAgo = (seconds: number) =>
    dbOf(e2e)
      .insert(ledgerProjectionHeartbeat)
      .values({
        projection: 'play_eligibility',
        beatAt: sql`now() - make_interval(secs => ${seconds})`,
      })
      .onConflictDoUpdate({
        target: ledgerProjectionHeartbeat.projection,
        set: { beatAt: sql`now() - make_interval(secs => ${seconds})` },
      });

  it('accepts a deposit while the platform heartbeat is fresh', async () => {
    const player = await newPlayer(e2e);
    await beatAgo(1);

    const res = await deposit(player);

    expect(res.status, await res.clone().text()).toBe(200);
  });

  it('refuses a deposit once the platform heartbeat is stale', async () => {
    const player = await newPlayer(e2e);
    await beatAgo(600);

    const res = await deposit(player);

    expect(res.status).toBe(503);
  });
});
