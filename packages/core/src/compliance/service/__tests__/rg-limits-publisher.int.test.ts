import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PLAY_ELIGIBILITY_PROJECTION,
  RG_LIMIT_LEDGER,
  RgLimitsSnapshotSchema,
  WALLET_COMMANDS,
  type Uuid,
} from '@openora/core/contracts';
import auditPlugin from '@openora/core/audit/plugin';
import identityPlugin from '@openora/core/pam/plugins/identity';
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
  walletBalance,
  walletTransaction,
} from '@openora/core/wallet/schema';
import { rgLimitVersion, userLimit } from '../../schema/index.js';
import { RgLimitsPublisher, republishSessionLimit } from '../rg-limits-publisher.service.js';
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
    publisher: new RgLimitsPublisher(container.get(RG_LIMIT_LEDGER), events),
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

  async function sessionPlayer(minutes: number) {
    const { db, container, publisher } = setup();
    const userId = randomUUID();
    await db
      .insert(user)
      .values({ id: userId, name: 'Session', username: userId, email: `${userId}@example.test` });
    await seedWalletWithBalance(testDb, userId, '20');
    const tomorrow = new Date(Date.now() + 86_400_000);
    await db.insert(session).values([
      { userId, token: randomUUID(), createdAt: minutesAgo(180), expiresAt: tomorrow },
      { userId, token: randomUUID(), createdAt: minutesAgo(70), expiresAt: tomorrow },
      { userId, token: randomUUID(), createdAt: minutesAgo(5), expiresAt: minutesAgo(1) },
    ]);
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
    const bet = () =>
      db.transaction((tx) =>
        container
          .get(WALLET_COMMANDS)
          .debit(tx, { userId, amount: '1', currency: 'USD', type: 'bet' }),
      );
    return { db, publisher, userId, limitId: limit?.id ?? '', bet };
  }

  it('counts from the latest active sign-in and refuses bets once the time is up', async () => {
    const { db, userId, limitId, bet } = await sessionPlayer(60);

    const [projected] = await db
      .select()
      .from(ledgerSessionLimit)
      .where(eq(ledgerSessionLimit.userId, userId));
    expect(projected).toEqual(
      expect.objectContaining({ limitId, minutes: 60, startedAt: expect.any(Date) }),
    );
    const startedAt = projected?.startedAt;
    if (!startedAt) {
      throw new Error('Expected the projection to carry the latest sign-in');
    }
    expect(Math.round((Date.now() - startedAt.getTime()) / 60_000)).toBe(70);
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

  it('applies a lowered limit at once', async () => {
    const { db, publisher, userId, bet } = await sessionPlayer(120);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });

    await db.transaction(async (tx) => {
      await tx.update(userLimit).set({ minutes: 60 }).where(eq(userLimit.userId, userId));
      await publisher.publish(tx, userId);
    });

    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });
  });

  it('lets the player bet again after a fresh sign-in', async () => {
    const { db, publisher, userId, bet } = await sessionPlayer(60);
    await expect(bet()).rejects.toMatchObject({ data: { limitType: 'session' } });

    await db.insert(session).values({
      userId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await republishSessionLimit(db, publisher, userId);

    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });

  it('drops the projection once the limit is removed', async () => {
    const { db, publisher, userId, bet } = await sessionPlayer(60);

    await db.transaction(async (tx) => {
      await tx.delete(userLimit).where(eq(userLimit.userId, userId));
      await publisher.publish(tx, userId);
    });

    expect(
      await db.select().from(ledgerSessionLimit).where(eq(ledgerSessionLimit.userId, userId)),
    ).toEqual([]);
    await expect(bet()).resolves.toMatchObject({ ok: true, moved: true });
  });
});
