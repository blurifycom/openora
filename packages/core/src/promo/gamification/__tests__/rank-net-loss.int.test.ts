import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WagerTrackingArgs } from '@openora/core/contracts';
import { findOneOrThrow, moneyEquals } from '@openora/core/server';
import { promoGrant, promoWeight, promoWeightProfile } from '@openora/core/promo/schema/bonus';
import { seedDefaultWeightProfile } from '@openora/core/promo/seed/bonus';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { rewardDependencies } from '../../../testing/gamification-reward-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { seedPlayerWithUser } from '../../../testing/seed-player.js';
import {
  promoRankConfig,
  promoRankPeriodPayout,
  promoRankPeriodWager,
  promoRankRoundWager,
  promoRankTier,
  type PromoRankConfig,
  type PromoRankTier,
} from '../schema/index.js';
import { RankPayoutService } from '../service/rank-payout.service.js';
import { RankService } from '../service/rank.service.js';
import {
  lastCompletePeriod,
  openPeriodKey,
  RANK_PERIOD_KINDS,
  type RankPeriodKind,
} from '../shared/rank-period.js';

const DAY_MS = 86_400_000;

let testDb: TestDb;
let rank: RankService;
let payout: RankPayoutService;
let flatPayout: RankPayoutService;
let ledger: ReturnType<typeof createCasinoLedger>;
let anchors: PromoRankConfig['payoutAnchors'];

beforeAll(async () => {
  testDb = await createTestDb();
  await seedDefaultWeightProfile(testDb.drizzle.db);
  const { drizzle, rates, audit, events, logger, grants, ledgerEligibility, walletReader } =
    rewardDependencies(testDb);
  const { db } = drizzle;
  await db.insert(promoRankTier).values({
    key: 'net-loss',
    name: 'Net loss',
    position: 0,
    currency: 'USD',
    wagerThreshold: '0',
    rakebackPercent: '0',
    dailyBonusPercent: '3.5',
    dailyNetLossPercent: '1.5',
    weeklyNetLossPercent: '1.5',
    monthlyBonus: '1',
    monthlyBonusPercent: '3.5',
    monthlyNetLossPercent: '1.5',
  });
  const terms = { wageringMultiplier: '1', expiryDays: 7 };
  ({ anchors } = findOneOrThrow(
    await db
      .insert(promoRankConfig)
      .values({
        eligibleProducts: ['casino', 'sportsbook'],
        rewards: { daily: terms, weekly: terms, monthly: terms },
      })
      .returning({ anchors: promoRankConfig.payoutAnchors }),
    new Error('Missing rank config'),
  ));
  rank = new RankService(drizzle, rates, audit, logger, 'margin');
  payout = new RankPayoutService(
    drizzle,
    grants,
    ledgerEligibility,
    rates,
    walletReader,
    events,
    logger,
    'margin',
  );
  flatPayout = new RankPayoutService(
    drizzle,
    grants,
    ledgerEligibility,
    rates,
    walletReader,
    events,
    logger,
    'flat',
  );
  ledger = createCasinoLedger(testDb, { wagerTracking: rank });
});

afterAll(async () => testDb?.drop());

beforeEach(async () => {
  await testDb.drizzle.db.update(promoRankConfig).set({ paidThrough: {} });
  await testDb.drizzle.db.delete(promoRankPeriodPayout);
});

const closeOfOpenPeriod = (kind: RankPeriodKind, at = new Date()) => {
  const opened = lastCompletePeriod(kind, at, anchors).end;
  if (kind === 'daily') {
    return new Date(opened.getTime() + DAY_MS);
  }
  if (kind === 'weekly') {
    return new Date(opened.getTime() + 7 * DAY_MS);
  }
  return lastCompletePeriod('monthly', new Date(opened.getTime() + 31 * DAY_MS), anchors).end;
};

const settle = async (userId: string) => {
  const paid: Partial<Record<RankPeriodKind, string>> = {};
  for (const kind of RANK_PERIOD_KINDS) {
    for (const event of await payout.payPeriodic(kind, closeOfOpenPeriod(kind))) {
      if (event.userId === userId && 'grantedAmount' in event) {
        paid[kind] = event.grantedAmount;
      }
    }
  }
  return paid;
};

const rankGrants = (userId: string) =>
  testDb.drizzle.db
    .select()
    .from(promoGrant)
    .where(and(eq(promoGrant.userId, userId), eq(promoGrant.source, 'rank')));

const dailyPeriod = async (userId: string, at: Date) =>
  findOneOrThrow(
    await testDb.drizzle.db
      .select()
      .from(promoRankPeriodWager)
      .where(
        and(
          eq(promoRankPeriodWager.userId, userId),
          eq(promoRankPeriodWager.kind, 'daily'),
          eq(promoRankPeriodWager.periodKey, openPeriodKey('daily', at, anchors)),
        ),
      ),
    new Error('Missing daily period'),
  );

const openPeriod = (userId: string) => dailyPeriod(userId, new Date());

const openRoundYesterday = (externalRoundId: string) =>
  testDb.drizzle.db
    .update(promoRankRoundWager)
    .set({ createdAt: sql`${promoRankRoundWager.createdAt} - interval '1 day'` })
    .where(eq(promoRankRoundWager.externalRoundId, externalRoundId));

const stakeYesterday = async (round: Awaited<ReturnType<typeof seedCasinoRound>>['base']) => {
  await play(round, '100');
  await openRoundYesterday(round.externalRoundId);
  await testDb.drizzle.db
    .update(promoRankPeriodWager)
    .set({ periodKey: openPeriodKey('daily', new Date(Date.now() - DAY_MS), anchors) })
    .where(
      and(eq(promoRankPeriodWager.userId, round.userId), eq(promoRankPeriodWager.kind, 'daily')),
    );
};

const paidDaily = (events: Awaited<ReturnType<RankPayoutService['payPeriodic']>>, userId: string) =>
  Object.fromEntries(
    events.flatMap((event) =>
      event.userId === userId && 'grantedAmount' in event ? [['daily', event.grantedAmount]] : [],
    ),
  );

const expectAmounts = (
  actual: Partial<Record<string, string>>,
  expected: Record<string, string>,
) => {
  expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
  for (const [key, amount] of Object.entries(expected)) {
    expect(moneyEquals(actual[key] ?? '', amount), `${key}: ${actual[key]}`).toBe(true);
  }
};

const expectNetLoss = async (userId: string, margin: string, netLoss: string) => {
  const period = await openPeriod(userId);
  expectAmounts({ margin: period.margin, netLoss: period.netLoss }, { margin, netLoss });
};

const play = async (
  round: Awaited<ReturnType<typeof seedCasinoRound>>['base'],
  stake: string,
  win?: string,
) => {
  const bet = { ...round, amount: stake, providerRefId: randomUUID() };
  expect(await ledger.api.bet(bet)).toMatchObject({ status: 'applied' });
  const credit = win === undefined ? null : { ...round, amount: win, providerRefId: randomUUID() };
  if (credit) {
    expect(await ledger.api.win(credit)).toMatchObject({ status: 'applied' });
  }
  return { bet, credit };
};

const close = async (round: Awaited<ReturnType<typeof seedCasinoRound>>['base']) =>
  expect(await ledger.api.closeRound(round)).toMatchObject({ status: 'closed' });

describe('rank periodic bonus on the net loss', () => {
  it('pays the house edge share plus the net loss share, counts a replayed win once and pays a period once', async () => {
    const { base } = await seedCasinoRound(testDb, '200');
    const { credit } = await play(base, '100', '40');
    expect(credit && (await ledger.api.win(credit))).toMatchObject({ status: 'replayed' });
    await expectNetLoss(base.userId, '4', '0');
    await close(base);

    expect(await openPeriod(base.userId)).toMatchObject({ staked: true });
    await expectNetLoss(base.userId, '4', '60');
    expectAmounts(await settle(base.userId), { daily: '1.04', weekly: '0.9', monthly: '1' });

    expect(await settle(base.userId)).toEqual({});
    expect(await rankGrants(base.userId)).toHaveLength(3);
  });

  it('pays only the house edge share when the player ends the period net up', async () => {
    const { base } = await seedCasinoRound(testDb, '200');
    await play(base, '100', '150');
    await close(base);

    await expectNetLoss(base.userId, '4', '-50');
    expectAmounts(await settle(base.userId), { daily: '0.14', monthly: '0.14' });
  });

  it('undoes a reversed stake and keeps a win the rollback left paid', async () => {
    const { base } = await seedCasinoRound(testDb, '300');
    await play(base, '100');
    const reversed = await play({ ...base, externalRoundId: randomUUID() }, '50');
    const rolledBackAfterWin = await play({ ...base, externalRoundId: randomUUID() }, '10', '15');
    for (const { bet } of [reversed, rolledBackAfterWin]) {
      expect(
        await ledger.api.reverse({
          ...bet,
          targetRefId: bet.providerRefId,
          providerRefId: randomUUID(),
        }),
      ).toMatchObject({ status: 'applied' });
    }
    for (const round of [base, reversed.bet, rolledBackAfterWin.bet]) {
      await close(round);
    }

    await expectNetLoss(base.userId, '4', '85');
    expectAmounts(await settle(base.userId), { daily: '1.415', weekly: '1.275', monthly: '1' });
  });

  it('leaves the bonus-funded part of a stake and of its win out of the net loss', async () => {
    const { base, balance } = await seedCasinoRound(testDb, '10');
    const { db } = testDb.drizzle;
    const profile = findOneOrThrow(
      await db.insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
      new Error('Missing weight profile'),
    );
    await db.insert(promoWeight).values({
      profileId: profile.id,
      scope: 'product',
      scopeRef: 'casino',
      contributionPercent: '100',
    });
    const granted = await db.transaction((tx) =>
      ledger.grants.grant(tx, {
        userId: base.userId,
        currency: 'USD',
        amount: '10',
        source: 'deposit',
        sourceRef: randomUUID(),
        actor: { type: 'system' },
        terms: { wageringMultiplier: '5', expiryDays: 30, weightProfileId: profile.id },
      }),
    );
    expect(granted).toMatchObject({ ok: true });

    await play(base, '20', '10');
    await close(base);

    expect(moneyEquals((await balance()) ?? '', '5')).toBe(true);
    await expectNetLoss(base.userId, '0.4', '5');
    expectAmounts(await settle(base.userId), { daily: '0.089', weekly: '0.075', monthly: '0.089' });
  });

  it('counts a settled bet once at settlement and takes it back out when the bet reopens', async () => {
    const { account } = await seedPlayerWithUser(testDb);
    const { db } = testDb.drizzle;
    const round = { providerName: 'sportsbook:test', externalRoundId: randomUUID() };
    const key = { userId: account.id, currency: 'USD', round };
    const stake: WagerTrackingArgs = {
      ...key,
      amount: '100',
      weightedAmount: '100',
      realAmount: '100',
      context: { product: 'sportsbook', provider: 'test', rtp: '0.96' },
    };
    const settled = {
      ...key,
      realAmount: '100',
      context: stake.context,
      qualifiedAt: new Date(),
    };
    const netLoss = async () => (await openPeriod(account.id)).netLoss;

    await db.transaction((tx) => rank.recordWager(tx, stake));
    expect(moneyEquals(await netLoss(), '0')).toBe(true);

    await db.transaction((tx) => rank.recordWin(tx, { ...key, realAmount: '30' }));
    expect(moneyEquals(await netLoss(), '0')).toBe(true);

    await db.transaction((tx) => rank.recordSettledWager(tx, settled));
    await db.transaction((tx) => rank.recordSettledWager(tx, settled));
    expect(moneyEquals(await netLoss(), '70')).toBe(true);

    await db.transaction((tx) => rank.reopenSettledWager(tx, { ...key, realAmount: '100' }));
    expect(moneyEquals(await netLoss(), '0')).toBe(true);

    await db.transaction((tx) => rank.recordSettledWager(tx, settled));
    expect(moneyEquals(await netLoss(), '100')).toBe(true);

    const voided = { ...key, round: { ...round, externalRoundId: randomUUID() } };
    await db.transaction((tx) => rank.recordWager(tx, { ...stake, ...voided }));
    await db.transaction((tx) => rank.reverseWager(tx, { ...voided, realAmount: '100' }));
    expect(moneyEquals(await netLoss(), '100')).toBe(true);
  });

  it('does not count a win alone as activity for a flat periodic bonus', async () => {
    const { base } = await seedCasinoRound(testDb, '100');
    await play(base, '10');
    await testDb.drizzle.db
      .delete(promoRankPeriodWager)
      .where(eq(promoRankPeriodWager.userId, base.userId));
    expect(
      await ledger.api.win({ ...base, amount: '15', providerRefId: randomUUID(), isFinal: true }),
    ).toMatchObject({ status: 'applied' });

    expect(await openPeriod(base.userId)).toMatchObject({ staked: false });
    await expectNetLoss(base.userId, '0', '-5');
    const paid = await flatPayout.payPeriodic('monthly', closeOfOpenPeriod('monthly'));
    expect(paid.filter(({ userId }) => userId === base.userId)).toEqual([]);
  });

  it('books a late closing round into the period its stake opened in until that period is paid', async () => {
    const { base } = await seedCasinoRound(testDb, '300');
    const yesterday = new Date(Date.now() - DAY_MS);
    await stakeYesterday(base);

    await ledger.api.win({ ...base, amount: '150', providerRefId: randomUUID(), isFinal: true });
    const staked = await dailyPeriod(base.userId, yesterday);
    expectAmounts(
      { margin: staked.margin, netLoss: staked.netLoss },
      { margin: '4', netLoss: '-50' },
    );
    await expect(openPeriod(base.userId)).rejects.toThrow('Missing daily period');

    expectAmounts(paidDaily(await payout.payPeriodic('daily', new Date()), base.userId), {
      daily: '0.14',
    });

    const late = { ...base, externalRoundId: randomUUID() };
    await play(late, '100');
    await openRoundYesterday(late.externalRoundId);
    await ledger.api.win({ ...late, amount: '30', providerRefId: randomUUID(), isFinal: true });
    await expectNetLoss(base.userId, '4', '70');
    expect(moneyEquals((await dailyPeriod(base.userId, yesterday)).netLoss, '-50')).toBe(true);
  });

  it('pays no net loss share on a round still open at the payout and books it once the round closes', async () => {
    const { base } = await seedCasinoRound(testDb, '300');
    await stakeYesterday(base);

    expectAmounts(paidDaily(await payout.payPeriodic('daily', new Date()), base.userId), {
      daily: '0.14',
    });

    await ledger.api.win({ ...base, amount: '100', providerRefId: randomUUID(), isFinal: true });
    await expect(openPeriod(base.userId)).rejects.toThrow('Missing daily period');

    const lost = { ...base, externalRoundId: randomUUID() };
    await play(lost, '100');
    await openRoundYesterday(lost.externalRoundId);
    await close(lost);
    await expectNetLoss(base.userId, '4', '100');
  });

  it('holds the payout of a period until a closing round booked into it commits', async () => {
    const { base } = await seedCasinoRound(testDb, '300');
    await stakeYesterday(base);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let booked = () => {};
    const locked = new Promise<void>((resolve) => {
      booked = resolve;
    });
    const key = {
      userId: base.userId,
      currency: 'USD',
      round: { providerName: base.providerName, externalRoundId: base.externalRoundId },
    };
    const win = testDb.drizzle.db.transaction(async (tx) => {
      await rank.recordWin(tx, { ...key, realAmount: '150' });
      await rank.closeRound(tx, key);
      booked();
      await gate;
    });
    await locked;

    let paidEarly = false;
    const paying = payout.payPeriodic('daily', new Date()).then((events) => {
      paidEarly = true;
      return events;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(paidEarly).toBe(false);
    } finally {
      release();
      await win;
    }
    expectAmounts(paidDaily(await paying, base.userId), { daily: '0.14' });
  });

  it('tracks no net loss under the flat basis', async () => {
    const { account } = await seedPlayerWithUser(testDb);
    const { drizzle, rates, audit, logger } = rewardDependencies(testDb);
    const flatRank = new RankService(drizzle, rates, audit, logger, 'flat');
    const round = { providerName: 'flat:test', externalRoundId: randomUUID() };
    const key = { userId: account.id, currency: 'USD', round };
    await drizzle.db.transaction((tx) =>
      flatRank.recordWager(tx, {
        ...key,
        amount: '100',
        weightedAmount: '100',
        realAmount: '100',
        context: { product: 'casino', provider: 'test', rtp: '0.96' },
      }),
    );
    await drizzle.db.transaction((tx) => flatRank.recordWin(tx, { ...key, realAmount: '40' }));

    const [tracked] = await drizzle.db
      .select()
      .from(promoRankRoundWager)
      .where(eq(promoRankRoundWager.externalRoundId, round.externalRoundId));
    expect(tracked).toMatchObject({ netLossCounted: false });
    expect(moneyEquals(tracked?.ladderStake ?? '', '0')).toBe(true);
    await expectNetLoss(account.id, '4', '0');
  });
});

describe('rank periodic bonus shares under the tier caps', () => {
  const setNetLossTier = (
    terms: Partial<Pick<PromoRankTier, 'dailyBonus' | 'dailyBonusPercent' | 'dailyNetLossPercent'>>,
  ) => testDb.drizzle.db.update(promoRankTier).set(terms).where(eq(promoRankTier.key, 'net-loss'));

  afterEach(async () => {
    await setNetLossTier({
      dailyBonus: null,
      dailyBonusPercent: '3.5',
      dailyNetLossPercent: '1.5',
    });
  });

  it('caps the combined house edge and net loss shares at the tier daily bonus', async () => {
    await setNetLossTier({ dailyBonus: '10' });
    const startedAt = new Date();
    const { base } = await seedCasinoRound(testDb, '2000');
    const bet = { ...base, amount: '1000', providerRefId: randomUUID() };
    expect(await ledger.api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.closeRound(base)).toMatchObject({ status: 'closed' });

    expectAmounts(
      paidDaily(
        await payout.payPeriodic('daily', closeOfOpenPeriod('daily', startedAt)),
        base.userId,
      ),
      { daily: '10' },
    );
  });

  it('pays only the net loss share when the tier has no house edge share', async () => {
    await setNetLossTier({ dailyBonus: '50', dailyBonusPercent: null, dailyNetLossPercent: '10' });
    const startedAt = new Date();
    const { base } = await seedCasinoRound(testDb, '600');
    const bet = { ...base, amount: '200', providerRefId: randomUUID() };
    const win = { ...base, amount: '50', providerRefId: randomUUID() };
    expect(await ledger.api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.win(win)).toMatchObject({ status: 'applied' });
    expect(await ledger.api.closeRound(base)).toMatchObject({ status: 'closed' });

    expectAmounts(
      paidDaily(
        await payout.payPeriodic('daily', closeOfOpenPeriod('daily', startedAt)),
        base.userId,
      ),
      { daily: '15' },
    );
  });
});
