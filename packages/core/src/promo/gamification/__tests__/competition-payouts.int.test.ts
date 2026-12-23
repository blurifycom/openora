import { randomUUID } from 'node:crypto';
import type { WagerTrackingArgs } from '@openora/core/contracts';
import { auditOutbox, createLogger, findOneOrThrow, moneyEquals } from '@openora/core/server';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { competitionDependencies } from '../../../testing/competition-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { seedPlayerWithUser } from '../../../testing/seed-player.js';
import {
  promoRace,
  promoRacePayout,
  promoRaceRoundWager,
  promoRaceWager,
  promoRankChallengeClaim,
  promoRankChallengeTier,
  promoRankChallengeWager,
} from '../schema/index.js';
import { createRacePayoutService } from '../service/race/race-payout.service.js';
import { recordRaceWager } from '../service/race/record-race-wager.js';
import { recordChallengeWager } from '../service/rank-challenge/record-challenge-wager.js';

let db: TestDb;
let dependencies: ReturnType<typeof competitionDependencies>;
const logger = createLogger('competition-test');

beforeAll(async () => {
  db = await createTestDb();
  dependencies = competitionDependencies(db);
});

afterAll(async () => db?.drop());

const wager = (userId: string, realAmount: string): WagerTrackingArgs => ({
  userId,
  currency: 'USD',
  amount: realAmount,
  weightedAmount: realAmount,
  realAmount,
  context: { product: 'casino', gameId: randomUUID(), provider: 'test' },
});

describe('competition payout', () => {
  it('settles a due race exactly once and freezes its standings', async () => {
    const { base, balance } = await seedCasinoRound(db, '50');
    const { drizzle } = db;
    const now = Date.now();
    const endAt = new Date(now + 3_600_000);
    const race = findOneOrThrow(
      await drizzle.db
        .insert(promoRace)
        .values({
          name: randomUUID(),
          currency: 'USD',
          startAt: new Date(now - 3_600_000),
          endAt,
          prizePool: '10',
          positions: [{ position: 1, prize: '10' }],
          eligibleProducts: ['casino'],
        })
        .returning(),
      new Error('Missing race'),
    );
    const { rates, identity } = dependencies;
    const standings = { drizzle, rates, logger, identity };
    const payouts = createRacePayoutService({
      ...dependencies,
      drizzle,
      payoutCurrency: 'USD',
      logger,
    });
    await drizzle.db.transaction((tx) => recordRaceWager(standings, tx, wager(base.userId, '20')));

    const result = await Promise.all([payouts.closeDue(endAt), payouts.closeDue(endAt)]);
    expect(result.flat()).toHaveLength(1);
    expect(await payouts.closeDue(endAt)).toEqual([]);
    expect(
      await drizzle.db.select().from(promoRacePayout).where(eq(promoRacePayout.raceId, race.id)),
    ).toMatchObject([{ userId: base.userId, position: 1, outcome: 'granted' }]);
    expect(
      await drizzle.db
        .select()
        .from(auditOutbox)
        .where(
          and(
            sql`${auditOutbox.entry}->>'action' = ${'promo.race.payout.settled'}`,
            sql`${auditOutbox.entry}->>'resourceId' = ${race.id}`,
          ),
        ),
    ).toHaveLength(1);
    expect(moneyEquals((await balance()) ?? '0', '60')).toBe(true);
    await drizzle.db.transaction((tx) => recordRaceWager(standings, tx, wager(base.userId, '15')));
    const [standing] = await drizzle.db
      .select()
      .from(promoRaceWager)
      .where(eq(promoRaceWager.raceId, race.id));
    expect(moneyEquals(standing?.wagered ?? '0', '20')).toBe(true);
  });

  it('adds every bet of a round to each open race in its own currency', async () => {
    const { base } = await seedCasinoRound(db, '50');
    const { drizzle } = db;
    const now = Date.now();
    const races = await drizzle.db
      .insert(promoRace)
      .values(
        ['USD', 'EUR'].map((currency) => ({
          name: randomUUID(),
          currency,
          startAt: new Date(now - 3_600_000),
          endAt: new Date(now + 30 * 86_400_000),
          prizePool: '10',
          positions: [{ position: 1, prize: '10' }],
          eligibleProducts: ['casino' as const],
        })),
      )
      .returning();
    const standings = {
      drizzle,
      rates: { ...dependencies.rates, convert: async (amount: string) => `${Number(amount) / 2}` },
      logger,
      identity: dependencies.identity,
    };
    const round = { providerName: 'test', externalRoundId: randomUUID() };
    for (const amount of ['20', '15']) {
      await drizzle.db.transaction((tx) =>
        recordRaceWager(standings, tx, { ...wager(base.userId, amount), round }),
      );
    }

    const totals = async (currency: string) => {
      const race = findOneOrThrow(
        races.filter((row) => row.currency === currency),
        new Error('Missing race'),
      );
      const [standing] = await drizzle.db
        .select()
        .from(promoRaceWager)
        .where(and(eq(promoRaceWager.raceId, race.id), eq(promoRaceWager.userId, base.userId)));
      const [counted] = await drizzle.db
        .select()
        .from(promoRaceRoundWager)
        .where(eq(promoRaceRoundWager.raceId, race.id));
      return [standing?.wagered, counted?.wagered, counted?.stake].map(Number);
    };
    expect(await totals('USD')).toEqual([35, 35, 35]);
    expect(await totals('EUR')).toEqual([17.5, 17.5, 35]);
  });

  it('pays the top two race places by wagered amount and nothing to the rest', async () => {
    const players = await Promise.all([
      seedCasinoRound(db, '50'),
      seedCasinoRound(db, '50'),
      seedCasinoRound(db, '50'),
    ]);
    const { drizzle } = db;
    const now = Date.now();
    const endAt = new Date(now + 7_200_000);
    const race = findOneOrThrow(
      await drizzle.db
        .insert(promoRace)
        .values({
          name: randomUUID(),
          currency: 'USD',
          startAt: new Date(now - 7_200_000),
          endAt,
          prizePool: '15',
          positions: [
            { position: 1, prize: '10' },
            { position: 2, prize: '5' },
          ],
          eligibleProducts: ['casino'],
        })
        .returning(),
      new Error('Missing race'),
    );
    const { rates, identity } = dependencies;
    const standings = { drizzle, rates, logger, identity };
    const payouts = createRacePayoutService({
      ...dependencies,
      drizzle,
      payoutCurrency: 'USD',
      logger,
    });
    const [leader, runnerUp, last] = players;
    if (!leader || !runnerUp || !last) {
      throw new Error('Missing race player');
    }
    for (const [player, amount] of [
      [leader, '30'],
      [runnerUp, '20'],
      [last, '10'],
    ] as const) {
      await drizzle.db.transaction((tx) =>
        recordRaceWager(standings, tx, wager(player.base.userId, amount)),
      );
    }

    expect(await payouts.closeDue(endAt)).toHaveLength(2);
    const rows = await drizzle.db
      .select()
      .from(promoRacePayout)
      .where(eq(promoRacePayout.raceId, race.id));
    expect(rows.map(({ userId, position, outcome }) => ({ userId, position, outcome }))).toEqual(
      expect.arrayContaining([
        { userId: leader.base.userId, position: 1, outcome: 'granted' },
        { userId: runnerUp.base.userId, position: 2, outcome: 'granted' },
      ]),
    );
    expect(rows).toHaveLength(2);
    for (const [player, expected] of [
      [leader, '60'],
      [runnerUp, '55'],
      [last, '50'],
    ] as const) {
      const balance = await player.balance();
      if (balance === undefined) {
        throw new Error('Missing race player balance');
      }
      expect(moneyEquals(balance, expected)).toBe(true);
    }
  });

  it('awards a first-to-reach tier to one of two players who cross it in parallel', async () => {
    const { drizzle } = db;
    const tier = findOneOrThrow(
      await drizzle.db
        .insert(promoRankChallengeTier)
        .values({
          key: randomUUID(),
          name: 'Concurrent tier',
          position: 1,
          currency: 'USD',
          wagerThreshold: '10',
          cashAmount: '5',
        })
        .returning(),
      new Error('Missing rank challenge tier'),
    );
    const accounts = await Promise.all([seedPlayerWithUser(db), seedPlayerWithUser(db)]);
    const challenge = {
      drizzle,
      rates: dependencies.rates,
      logger,
      identity: dependencies.identity,
    };
    await Promise.all(
      accounts.map(({ account }) =>
        drizzle.db.transaction((tx) =>
          recordChallengeWager(challenge, tx, wager(account.id, '10')),
        ),
      ),
    );
    const claims = await drizzle.db
      .select()
      .from(promoRankChallengeClaim)
      .where(eq(promoRankChallengeClaim.tierId, tier.id));
    expect(claims).toHaveLength(1);
    expect(accounts.map(({ account }) => account.id)).toContain(claims[0]?.userId);
    const totals = await Promise.all(
      accounts.map(({ account }) =>
        drizzle.db
          .select()
          .from(promoRankChallengeWager)
          .where(eq(promoRankChallengeWager.userId, account.id)),
      ),
    );
    expect(totals.every(([total]) => moneyEquals(total?.lifetimeWagered ?? '0', '10'))).toBe(true);
  });
});
