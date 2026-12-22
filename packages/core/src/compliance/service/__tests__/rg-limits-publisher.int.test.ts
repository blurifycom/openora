import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PLAY_ELIGIBILITY_PROJECTION,
  RG_LIMIT_LEDGER,
  RgLimitsSnapshotSchema,
  WALLET_COMMANDS,
  type RgLimitLedgerPort,
  type Uuid,
} from '@openora/core/contracts';
import auditPlugin from '@openora/core/audit/plugin';
import identityPlugin from '@openora/core/pam/plugins/identity';
import { EVENT_BUS, eventOutbox } from '@openora/core/server';
import walletPlugin from '@openora/core/wallet/plugin';
import {
  createTestDb,
  createTestRedis,
  type TestDb,
  type TestRedis,
} from '../../../testing/real-infra.js';
import { seedWalletWithBalance } from '../../../testing/seed-wallet.js';
import { session, user } from '@openora/core/pam/schema/identity';
import {
  ledgerSessionLimit,
  ledgerUserLimit,
  ledgerUserLimitVersion,
  walletBalance,
  walletTransaction,
} from '@openora/core/wallet/schema';
import { rgFlag, rgLimitVersion, userLimit } from '../../schema/index.js';
import { backfillRgLimits } from '../rg-projection/backfill-rg-limits.js';
import { readSnapshots } from '../rg-projection/read-snapshots.js';
import {
  republishSessionLimit,
  stopSessionLimitClock,
} from '../rg-projection/republish-rg-limits.js';
import { createRgLimitsPublisher } from '../rg-projection/create-rg-limits-publisher.js';
import { createRgMonitorDeps } from '../rg-monitoring/deps.js';
import { sweepRgFlags } from '../rg-monitoring/sweep-rg-flags.js';
import { complianceServices, userEvents } from './compliance-fixture.js';

let testDb: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  testDb = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([testDb?.drop(), redis?.quit()]);
});

function setup() {
  const { drizzle } = testDb;
  const { db } = drizzle;
  const { events, container } = complianceServices(testDb, redis, [
    identityPlugin,
    auditPlugin,
    walletPlugin,
  ]);
  return {
    db,
    container,
    publisher: createRgLimitsPublisher(container.get(RG_LIMIT_LEDGER), events),
  };
}

function seedWagerLimit(db: Pick<TestDb['drizzle']['db'], 'insert'>, userId: Uuid, amount: string) {
  return db
    .insert(userLimit)
    .values({ userId, type: 'wager', period: 'daily', currency: 'USD', amount });
}

describe('wager-limit projection', () => {
  it('rolls back the source limit, projection, version and outbox together', async () => {
    const { db, publisher } = setup();
    const userId = randomUUID();

    await expect(
      db.transaction(async (tx) => {
        await seedWagerLimit(tx, userId, '8');
        await publisher.publish(tx, userId);
        throw new Error('caller rolled back');
      }),
    ).rejects.toThrow('caller rolled back');

    expect(await db.select().from(userLimit).where(eq(userLimit.userId, userId))).toEqual([]);
    expect(
      await db.select().from(ledgerUserLimit).where(eq(ledgerUserLimit.userId, userId)),
    ).toEqual([]);
    expect(await db.select().from(rgLimitVersion).where(eq(rgLimitVersion.userId, userId))).toEqual(
      [],
    );
    expect(await userEvents(db, userId, 'compliance.rg_limits.changed')).toEqual([]);
  });

  it('allows only one of two bets racing for the remaining wager limit', async () => {
    const { db, container, publisher } = setup();
    const userId = randomUUID();
    const { id: walletId } = await seedWalletWithBalance(testDb, userId, '20');
    const eligibility = container.get(PLAY_ELIGIBILITY_PROJECTION);
    await db.transaction(async (tx) => {
      await eligibility.write(
        {
          userId,
          version: 1,
          rgBlocked: false,
          rgBlockedUntil: null,
          isActive: true,
          banned: false,
          banExpires: null,
          status: 'active',
        },
        tx,
      );
      await seedWagerLimit(tx, userId, '8');
      await publisher.publish(tx, userId);
    });
    const commands = container.get(WALLET_COMMANDS);
    const placeBet = () =>
      db.transaction((tx) =>
        commands.debit(tx, {
          userId,
          amount: '8',
          currency: 'USD',
          type: 'bet',
        }),
      );

    const results = await Promise.allSettled([placeBet(), placeBet()]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toEqual([
      expect.objectContaining({ value: expect.objectContaining({ ok: true, moved: true }) }),
    ]);
    expect(results.filter(({ status }) => status === 'rejected')).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({
          data: expect.objectContaining({
            reason: 'wager_limit_exceeded',
            used: '8.000000000000000000',
          }),
        }),
      }),
    ]);
    const bets = await db
      .select()
      .from(walletTransaction)
      .where(and(eq(walletTransaction.walletId, walletId), eq(walletTransaction.type, 'bet')));
    expect(bets).toEqual([
      expect.objectContaining({ status: 'completed', amount: '8.000000000000000000' }),
    ]);
    expect(
      await db
        .select({ amount: walletBalance.amount })
        .from(walletBalance)
        .where(eq(walletBalance.walletId, walletId)),
    ).toEqual([{ amount: '12.000000000000000000' }]);
    expect(await userEvents(db, userId, 'compliance.rg_limits.changed')).toEqual([
      {
        payload: expect.objectContaining({
          version: 1,
          limits: [expect.objectContaining({ type: 'wager', amount: '8.000000000000000000' })],
        }),
      },
    ]);
  });

  it('projects a loss limit into the ledger and its changed event', async () => {
    const { db, publisher } = setup();
    const userId = randomUUID();

    await db.transaction(async (tx) => {
      await tx
        .insert(userLimit)
        .values({ userId, type: 'loss', period: 'weekly', currency: 'EUR', amount: '40' });
      await publisher.publish(tx, userId);
    });

    expect(
      await db
        .select({ type: ledgerUserLimit.type, period: ledgerUserLimit.period })
        .from(ledgerUserLimit)
        .where(eq(ledgerUserLimit.userId, userId)),
    ).toEqual([{ type: 'loss', period: 'weekly' }]);
    const [event] = await userEvents(db, userId, 'compliance.rg_limits.changed');
    expect(RgLimitsSnapshotSchema.parse(event?.payload).limits).toEqual([
      expect.objectContaining({ type: 'loss', currency: 'EUR' }),
    ]);
  });
});

describe('session-limit projection', () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const tomorrow = () => new Date(Date.now() + 86_400_000);

  async function sessionPlayer(minutes: number, signInsMinutesAgo: readonly number[] = [70]) {
    const { db, container, publisher } = setup();
    const ledger = container.get(RG_LIMIT_LEDGER);
    const userId = randomUUID();
    await db
      .insert(user)
      .values({ id: userId, name: 'Session', username: userId, email: `${userId}@example.test` });
    await seedWalletWithBalance(testDb, userId, '20');
    if (signInsMinutesAgo.length > 0) {
      await db.insert(session).values(
        signInsMinutesAgo.map((ago) => ({
          userId,
          token: randomUUID(),
          createdAt: minutesAgo(ago),
          expiresAt: tomorrow(),
        })),
      );
    }
    const [limit] = await db
      .insert(userLimit)
      .values({ userId, type: 'session', period: 'session', minutes })
      .returning();
    await db.transaction(async (tx) => {
      await container.get(PLAY_ELIGIBILITY_PROJECTION).write(
        {
          userId,
          version: 1,
          rgBlocked: false,
          rgBlockedUntil: null,
          isActive: true,
          banned: false,
          banExpires: null,
          status: 'active',
        },
        tx,
      );
      await publisher.publish(tx, userId);
    });
    const commands = container.get(WALLET_COMMANDS);
    const bet = () =>
      db.transaction((tx) =>
        commands.debit(tx, { userId, amount: '1', currency: 'USD', type: 'bet' }),
      );
    const win = () =>
      db.transaction((tx) =>
        commands.credit(tx, { userId, amount: '2', currency: 'USD', type: 'win' }),
      );
    const projection = () =>
      db.select().from(ledgerSessionLimit).where(eq(ledgerSessionLimit.userId, userId));
    const versionRow = async () => {
      const [row] = await db.select().from(rgLimitVersion).where(eq(rgLimitVersion.userId, userId));
      return row;
    };
    const signIn = () =>
      db.insert(session).values({ userId, token: randomUUID(), expiresAt: tomorrow() });
    const signOut = () => db.delete(session).where(eq(session.userId, userId));
    return {
      db,
      container,
      ledger,
      publisher,
      userId,
      limitId: limit?.id ?? '',
      bet,
      win,
      projection,
      versionRow,
      signIn,
      signOut,
    };
  }

  const elapsedMinutes = (startedAt: Date | null | undefined) =>
    startedAt ? Math.round((Date.now() - startedAt.getTime()) / 60_000) : null;

  it('lets bets through inside the limit', async () => {
    const { bet } = await sessionPlayer(60, [10]);

    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('counts from the latest sign-in and refuses bets once the time is up', async () => {
    const { db, userId, limitId, bet, projection } = await sessionPlayer(60, [180, 70]);
    await db.insert(session).values({
      userId,
      token: randomUUID(),
      createdAt: minutesAgo(75),
      expiresAt: minutesAgo(1),
    });

    const [projected] = await projection();
    expect(projected).toEqual(expect.objectContaining({ limitId, minutes: 60 }));
    expect(elapsedMinutes(projected?.startedAt)).toBe(70);
    await expect(bet()).rejects.toMatchObject({
      data: {
        reason: 'wager_limit_exceeded',
        limitType: 'session',
        period: 'session',
        limit: '60',
        used: '70',
        currency: null,
      },
    });
  });

  it('still pays a win once the time is up', async () => {
    const { bet, win } = await sessionPlayer(30, [31]);

    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
    await expect(win()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('applies a lowered limit at once', async () => {
    const { db, publisher, userId, bet } = await sessionPlayer(120);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });

    await db.transaction(async (tx) => {
      await tx.update(userLimit).set({ minutes: 60 }).where(eq(userLimit.userId, userId));
      await publisher.publish(tx, userId);
    });

    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
  });

  it('refuses a bet once the player signs out and the heal runs', async () => {
    const { db, ledger, bet, projection, versionRow, signOut } = await sessionPlayer(60, [10]);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
    const before = await versionRow();

    await signOut();
    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });

    expect(before).toBeDefined();
    expect(await versionRow()).toEqual(
      expect.objectContaining({ version: before!.version + 1, sessionStartedAt: null }),
    );
    expect(await projection()).toEqual([expect.objectContaining({ startedAt: null })]);
    await expect(bet()).rejects.toMatchObject({
      data: { reason: 'wager_limit_exceeded', limitType: 'session', used: '60' },
    });
  });

  it('refuses a bet once the sign-in expires and the heal runs', async () => {
    const { db, ledger, userId, bet } = await sessionPlayer(60, [10]);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });

    await db
      .update(session)
      .set({ expiresAt: minutesAgo(1) })
      .where(eq(session.userId, userId));
    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });

    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
  });

  it('leaves a player whose sign-in has not changed alone on the heal', async () => {
    const { db, ledger, versionRow } = await sessionPlayer(60, [10]);
    const before = await versionRow();

    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });

    expect(await versionRow()).toEqual(before);
  });

  it('reads the same snapshot before and after a sign-out, so the projection shows no drift', async () => {
    const { db, ledger, userId, signOut } = await sessionPlayer(60);
    const [before] = await readSnapshots(db, [userId]);

    await signOut();
    const snapshots = await readSnapshots(db, [userId]);

    expect(snapshots).toEqual([before]);
    expect(await ledger.drifted(snapshots)).toEqual([]);
  });

  it('refuses a player with no sign-in on record until they sign in', async () => {
    const { db, ledger, publisher, userId, bet, projection } = await sessionPlayer(60, []);
    await backfillRgLimits(db, ledger);
    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });
    expect(await projection()).toEqual([expect.objectContaining({ startedAt: null })]);
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session', used: '60' } });

    await db.insert(session).values({ userId, token: randomUUID(), expiresAt: tomorrow() });
    await db.transaction((tx) => republishSessionLimit(tx, publisher, userId));

    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('lets the player bet again after a fresh sign-in and bumps the version with it', async () => {
    const { db, ledger, publisher, userId, bet, versionRow, signIn } = await sessionPlayer(60);
    const before = await versionRow();
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });

    await signIn();
    await db.transaction((tx) => republishSessionLimit(tx, publisher, userId));

    const after = await versionRow();
    expect(before).toBeDefined();
    expect(after?.version).toBe(before!.version + 1);
    expect(elapsedMinutes(after?.sessionStartedAt)).toBe(0);
    expect(await ledger.drifted(await readSnapshots(db, [userId]))).toEqual([]);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('catches up a sign-in whose re-publish never landed on the boot backfill', async () => {
    const { db, ledger, bet, signIn } = await sessionPlayer(60);
    await signIn();
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });

    await backfillRgLimits(db, ledger);

    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('heals a sign-in whose re-publish never landed on the next tick, with no start on record', async () => {
    const { db, ledger, bet, signIn } = await sessionPlayer(60, []);
    await signIn();
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });

    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });

    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('heals a lost re-publish on the next tick when the sign-in is older than the window', async () => {
    const { db, ledger, userId, bet, projection } = await sessionPlayer(60, []);
    await db
      .insert(session)
      .values({ userId, token: randomUUID(), createdAt: minutesAgo(20), expiresAt: tomorrow() });
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });

    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });

    expect(elapsedMinutes((await projection())[0]?.startedAt)).toBe(20);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('heals the other players when one player fails to re-publish on the tick', async () => {
    const failing = await sessionPlayer(60, []);
    const healed = await sessionPlayer(60, []);
    await Promise.all([failing.signIn(), healed.signIn()]);
    const ledger: Pick<RgLimitLedgerPort, 'write' | 'drifted'> = {
      write: (snapshot, tx) =>
        snapshot.userId === failing.userId
          ? Promise.reject(new Error('ledger unavailable'))
          : failing.ledger.write(snapshot, tx),
      drifted: (snapshots) => failing.ledger.drifted(snapshots),
    };

    await expect(
      backfillRgLimits(failing.db, ledger, { changedSince: minutesAgo(1) }),
    ).resolves.toBeGreaterThan(0);

    await expect(failing.bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
    await expect(healed.bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('records a sign-in that commits while a re-publish waits on the version lock', async () => {
    const { db, publisher, userId, versionRow, signIn } = await sessionPlayer(60, [70]);
    let lockAcquired = () => {};
    let release = () => {};
    const lockTaken = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = db.transaction(async (tx) => {
      await tx.select().from(rgLimitVersion).where(eq(rgLimitVersion.userId, userId)).for('update');
      lockAcquired();
      await released;
    });
    await lockTaken;

    const republish = db.transaction((tx) => publisher.publish(tx, userId));
    await vi.waitFor(async () => {
      const waiting = await db.execute(sql`
        select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query ilike '%rg_limit_version%'`);
      expect(waiting.rows).not.toHaveLength(0);
    });
    await signIn();
    release();
    await Promise.all([holder, republish]);

    expect(elapsedMinutes((await versionRow())?.sessionStartedAt)).toBe(0);
  });

  it('ends the sign-in and requests a repair when the re-publish fails', async () => {
    const { db, container, ledger, userId, projection, versionRow } = await sessionPlayer(60, [10]);
    const failing = createRgLimitsPublisher(
      {
        remote: false,
        write: async (snapshot, tx) => {
          await ledger.write(snapshot, tx);
          throw new Error('ledger unavailable');
        },
      },
      container.get(EVENT_BUS),
    );
    const [versionBefore, projectionBefore] = [await versionRow(), await projection()];

    await db.transaction(async (tx) => {
      await tx
        .update(session)
        .set({ expiresAt: sql`now()` })
        .where(eq(session.userId, userId));
      await stopSessionLimitClock(tx, failing, container.get(EVENT_BUS), userId);
    });

    const active = await db
      .select({ id: session.id })
      .from(session)
      .where(and(eq(session.userId, userId), sql`${session.expiresAt} > now()`));
    expect(active).toEqual([]);
    const repairs = await db
      .select({ payload: eventOutbox.payload })
      .from(eventOutbox)
      .where(
        and(
          eq(eventOutbox.topic, 'compliance.rg_limits.repair_requested'),
          sql`${eventOutbox.payload} -> 'userIds' ? ${userId}`,
        ),
      );
    expect(repairs).toHaveLength(1);
    expect(projectionBefore[0]?.startedAt).not.toBeNull();
    expect(await projection()).toEqual(projectionBefore);
    expect(await versionRow()).toEqual(versionBefore);
  });

  it("records a sign-out that races a player's first limit on the version lock", async () => {
    const { db, publisher, userId, bet, projection, versionRow } = await sessionPlayer(60, [10]);
    await db.delete(userLimit).where(eq(userLimit.userId, userId));
    await db.delete(rgLimitVersion).where(eq(rgLimitVersion.userId, userId));
    await db.delete(ledgerSessionLimit).where(eq(ledgerSessionLimit.userId, userId));
    await db.delete(ledgerUserLimitVersion).where(eq(ledgerUserLimitVersion.userId, userId));
    expect(await versionRow()).toBeUndefined();
    let limitPublished = () => {};
    let commitLimit = () => {};
    const published = new Promise<void>((resolve) => {
      limitPublished = resolve;
    });
    const committed = new Promise<void>((resolve) => {
      commitLimit = resolve;
    });
    const setLimit = db.transaction(async (tx) => {
      await tx
        .insert(userLimit)
        .values({ userId, type: 'session', period: 'session', minutes: 60 });
      await publisher.publish(tx, userId);
      limitPublished();
      await committed;
    });
    await published;

    let signedOut = false;
    const signOut = db
      .transaction(async (tx) => {
        await tx
          .update(session)
          .set({ expiresAt: sql`now()` })
          .where(eq(session.userId, userId));
        await republishSessionLimit(tx, publisher, userId);
      })
      .finally(() => {
        signedOut = true;
      });
    await vi.waitFor(async () => {
      if (signedOut) {
        return;
      }
      const waiting = await db.execute(sql`
        select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
          and query ilike '%pg_advisory_xact_lock%'`);
      expect(waiting.rows).not.toHaveLength(0);
    });
    commitLimit();
    await Promise.all([setLimit, signOut]);

    expect((await projection())[0]?.startedAt).toBeNull();
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
  });

  it('records a renewed sign-in expiry on the heal only once the recorded one is a day away', async () => {
    const { db, ledger, publisher, userId, versionRow } = await sessionPlayer(60, [10]);
    const expireIn = (hours: number) =>
      db
        .update(session)
        .set({ expiresAt: sql`now() + ${hours} * interval '1 hour'` })
        .where(eq(session.userId, userId));
    await expireIn(30 * 24);
    await db.transaction((tx) => publisher.publish(tx, userId));
    const recorded = await versionRow();

    await expireIn(31 * 24);
    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });
    expect(await versionRow()).toEqual(recorded);

    await db
      .update(rgLimitVersion)
      .set({ sessionEndsAt: sql`now() + interval '12 hours'` })
      .where(eq(rgLimitVersion.userId, userId));
    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });
    const renewed = await versionRow();
    expect(renewed?.version).toBe((recorded?.version ?? 0) + 1);
    expect(renewed?.sessionEndsAt?.getTime()).toBeGreaterThan(Date.now() + 30 * 86_400_000);
  });

  it('keeps one identical row when the same sign-in is re-published repeatedly', async () => {
    const { db, publisher, userId, projection } = await sessionPlayer(60, [10]);
    const [first] = await projection();

    await Promise.all(
      Array.from({ length: 5 }, () =>
        db.transaction((tx) => republishSessionLimit(tx, publisher, userId)),
      ),
    );

    const rows = await projection();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.startedAt?.getTime()).toBe(first?.startedAt?.getTime());
  });

  it('binds the tighter of two session limit rows in every read', async () => {
    const { db, publisher, userId, limitId, projection } = await sessionPlayer(90, [10]);
    const [tighter] = await db
      .insert(userLimit)
      .values({ userId, type: 'session', period: 'session', minutes: 30 })
      .returning();
    await db.transaction((tx) => publisher.publish(tx, userId));

    expect(limitId).not.toBe(tighter?.id);
    expect(await projection()).toEqual([
      expect.objectContaining({ limitId: tighter?.id, minutes: 30 }),
    ]);
    const [snapshot] = await readSnapshots(db, [userId]);
    expect(snapshot?.session).toEqual(
      expect.objectContaining({ limitId: tighter?.id, minutes: 30 }),
    );
  });

  it('leaves the held session row alone when a snapshot has no session field', async () => {
    const { db, ledger, userId, bet, projection, versionRow } = await sessionPlayer(30, [31]);
    const held = await projection();
    const legacy = RgLimitsSnapshotSchema.parse({
      userId,
      version: ((await versionRow())?.version ?? 0) + 1,
      limits: [],
    });

    await db.transaction((tx) => ledger.write(legacy, tx));

    expect(await projection()).toEqual(held);
    expect(await ledger.drifted([legacy])).toEqual([]);
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
  });

  it('heals a missing or tampered projection row from the recorded sign-in', async () => {
    const { db, ledger, userId, projection } = await sessionPlayer(60, [10]);
    await db.delete(ledgerSessionLimit).where(eq(ledgerSessionLimit.userId, userId));

    expect(await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) })).toBeGreaterThan(0);
    expect(await projection()).toEqual([expect.objectContaining({ minutes: 60 })]);

    await db
      .update(ledgerSessionLimit)
      .set({ startedAt: minutesAgo(999) })
      .where(eq(ledgerSessionLimit.userId, userId));
    await backfillRgLimits(db, ledger, { changedSince: minutesAgo(1) });

    const [row] = await projection();
    expect(elapsedMinutes(row?.startedAt)).toBe(10);
  });

  it('neither deadlocks nor lets a bet slip past the limit while re-publishes race', async () => {
    const { db, publisher, userId, bet } = await sessionPlayer(1, [0.95]);
    const outcomes: { startedAt: number; endedAt: number; ok: boolean }[] = [];
    const stopAt = Date.now() + 4000;
    const worker = async () => {
      while (Date.now() < stopAt) {
        const startedAt = Date.now();
        const ok = await bet().then(
          () => true,
          (error: unknown) => {
            expect(error).toMatchObject({ data: { limitType: 'session' } });
            return false;
          },
        );
        outcomes.push({ startedAt, endedAt: Date.now(), ok });
      }
    };
    const republisher = async () => {
      while (Date.now() < stopAt) {
        await db.transaction((tx) => publisher.publish(tx, userId));
      }
    };

    await Promise.all([worker(), worker(), worker(), republisher(), republisher()]);

    const allowed = outcomes.filter((outcome) => outcome.ok);
    const firstRefusalEnded = Math.min(
      ...outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.endedAt),
    );
    expect(allowed).not.toHaveLength(0);
    expect(firstRefusalEnded).toBeLessThan(Infinity);
    expect(allowed.filter((outcome) => outcome.startedAt > firstRefusalEnded)).toEqual([]);
  });

  it('flags session time from the same sign-in the gate counts from', async () => {
    const { db, ledger, userId } = await sessionPlayer(60, [120, 10]);
    const monitoring = createRgMonitorDeps({ drizzle: testDb.drizzle, ledger });

    await sweepRgFlags(monitoring);

    expect(
      await db
        .select()
        .from(rgFlag)
        .where(
          and(
            eq(rgFlag.userId, userId),
            eq(rgFlag.flagType, 'session_time'),
            eq(rgFlag.status, 'active'),
          ),
        ),
    ).toEqual([]);
  });

  it('refuses bets on a session limit the snapshot contract rejects without failing the publish', async () => {
    const { db, publisher, userId, limitId, bet, projection } = await sessionPlayer(0, [10]);

    await db.transaction(async (tx) => {
      await seedWagerLimit(tx, userId, '50');
      await publisher.publish(tx, userId);
    });

    expect(
      await db.select().from(ledgerUserLimit).where(eq(ledgerUserLimit.userId, userId)),
    ).toEqual([expect.objectContaining({ type: 'wager' })]);
    expect(await projection()).toEqual([
      expect.objectContaining({ limitId, minutes: 1, startedAt: null }),
    ]);
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
  });

  it('still repairs limit drift when the session pass of the heal fails', async () => {
    const { db, ledger, userId, projection } = await sessionPlayer(60, [10]);
    await db.delete(ledgerSessionLimit).where(eq(ledgerSessionLimit.userId, userId));
    const sessionPassFails = new Proxy(db, {
      get(target, key, receiver) {
        if (key === 'selectDistinct') {
          return () => {
            throw new Error('candidates unavailable');
          };
        }
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });

    expect(await backfillRgLimits(sessionPassFails, ledger)).toBeGreaterThan(0);
    expect(await projection()).toEqual([expect.objectContaining({ minutes: 60 })]);
  });

  it('drops the projection once the limit is removed', async () => {
    const { db, publisher, userId, bet, projection } = await sessionPlayer(60);

    await db.transaction(async (tx) => {
      await tx.delete(userLimit).where(eq(userLimit.userId, userId));
      await publisher.publish(tx, userId);
    });

    expect(await projection()).toEqual([]);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });
});
