import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RgLimitExceededError,
  RgRateUnavailableError,
  periodWindow,
  type RgLimitExceededData,
  type RgLimitsSnapshot,
  type SportsbookReserveArgs,
  type Uuid,
} from '@openora/core/contracts';
import { moneyScaleBy } from '@openora/core/server';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import {
  PROVIDER,
  applied,
  balanceOf,
  bootLedger,
  money,
  reserveArgs,
  seedBettor,
  txId,
  type LedgerHarness,
} from '../../../testing/sportsbook-ledger-harness.js';
import { ledgerUserLimit, walletTransaction } from '../../schema/index.js';
import { createLedgerRgLimits } from '../ledger-rg-limits/create-ledger-rg-limits.js';

const CASINO = 'casino-int';

let h: LedgerHarness;

beforeAll(async () => {
  h = await bootLedger();
  await h.testDb.drizzle.db.insert(exchangeRateQuote).values({
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    rate: '2',
    providerAsOf: new Date(),
  });
}, 120_000);

afterAll(() => h.testDb.drop());

const db = () => h.testDb.drizzle.db;

type LimitInput = {
  type: 'deposit' | 'wager' | 'loss';
  amount: string;
  period?: 'daily' | 'weekly' | 'monthly';
  currency?: string | null;
  changedAt?: Date;
};

async function player(...limits: LimitInput[]) {
  const bettor = await seedBettor(h.testDb, '1000');
  const ids = limits.map(() => randomUUID());
  if (limits.length > 0) {
    await db()
      .insert(ledgerUserLimit)
      .values(
        limits.map((limit, i) => ({
          limitId: ids[i] ?? '',
          userId: bettor.userId,
          type: limit.type,
          period: limit.period ?? 'daily',
          amount: limit.amount,
          currency: limit.currency === undefined ? 'USD' : limit.currency,
          changedAt: limit.changedAt ?? new Date(),
        })),
      );
  }
  const setLimit = (amount: string) =>
    db()
      .update(ledgerUserLimit)
      .set({ amount })
      .where(eq(ledgerUserLimit.limitId, ids[0] ?? ''));
  return { ...bettor, setLimit };
}

const ref = (round: string = randomUUID()) => ({
  providerName: CASINO,
  providerRefId: randomUUID(),
  externalRoundId: round,
});

function stake(
  userId: Uuid,
  amount: string,
  providerRef = ref(),
  currency = 'USD',
): ReturnType<LedgerHarness['walletCommands']['debit']> {
  return db().transaction((tx) =>
    h.walletCommands.debit(tx, { userId, amount, currency, type: 'bet', providerRef }),
  );
}

function credit(
  userId: Uuid,
  amount: string,
  type: 'win' | 'bet_reversal',
  round: string,
  reversesTransactionId?: Uuid,
) {
  return db().transaction((tx) =>
    h.walletCommands.credit(tx, {
      userId,
      amount,
      currency: 'USD',
      type,
      providerRef: ref(round),
      ...(reversesTransactionId ? { reversesTransactionId } : {}),
    }),
  );
}

async function moved(outcome: ReturnType<typeof stake>) {
  const result = await outcome;
  if (!result.ok || !result.moved) {
    throw new Error('the stake did not move');
  }
  return result;
}

async function refusal(outcome: Promise<unknown>) {
  const error = await outcome.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(RgLimitExceededError);
  const data = (error as RgLimitExceededError).data;
  return { ...data, limit: Number(data.limit), used: Number(data.used) };
}

const refused = (data: Partial<Omit<RgLimitExceededData, 'limit' | 'used'>> & { used?: number }) =>
  expect.objectContaining({ reason: 'wager_limit_exceeded', ...data });

const betRows = (walletId: Uuid) =>
  db()
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .where(and(eq(walletTransaction.walletId, walletId), eq(walletTransaction.type, 'bet')));

describe('a loss limit at the stake gate', () => {
  it('lets a stake reach the limit exactly and refuses one cent past it', async () => {
    const reached = await player({ type: 'loss', amount: '50' });
    await moved(stake(reached.userId, '50'));
    expect(await balanceOf(h.testDb, reached.walletId)).toBe(money(950));

    expect(await refusal(stake(reached.userId, '0.01'))).toEqual({
      reason: 'wager_limit_exceeded',
      limitType: 'loss',
      period: 'daily',
      limit: 50,
      used: 50,
      currency: 'USD',
    });
    expect(await balanceOf(h.testDb, reached.walletId)).toBe(money(950));

    const fresh = await player({ type: 'loss', amount: '50' });
    expect(await refusal(stake(fresh.userId, '50.01'))).toMatchObject({
      limitType: 'loss',
      used: 0,
    });
    expect(await betRows(fresh.walletId)).toEqual([]);
  });

  it('reports the wager limit when both refuse and the loss limit when only it does', async () => {
    const both = await player({ type: 'wager', amount: '20' }, { type: 'loss', amount: '20' });
    expect(await refusal(stake(both.userId, '30'))).toEqual(refused({ limitType: 'wager' }));

    const lossOnly = await player({ type: 'wager', amount: '100' }, { type: 'loss', amount: '20' });
    expect(await refusal(stake(lossOnly.userId, '30'))).toEqual(refused({ limitType: 'loss' }));
  });

  it('never refuses a win or a bet reversal', async () => {
    const capped = await player({ type: 'loss', amount: '50' });
    const lost = ref();
    const reversed = ref();
    await moved(stake(capped.userId, '30', lost));
    const reversible = await moved(stake(capped.userId, '20', reversed));
    await capped.setLimit('0');

    expect(await credit(capped.userId, '10', 'win', lost.externalRoundId)).toMatchObject({
      ok: true,
      moved: true,
    });
    expect(
      await credit(
        capped.userId,
        '20',
        'bet_reversal',
        reversed.externalRoundId,
        reversible.transactionId,
      ),
    ).toMatchObject({ ok: true, moved: true });
    expect(await refusal(stake(capped.userId, '0.01'))).toEqual(
      refused({ limitType: 'loss', used: 20 }),
    );
    expect(await balanceOf(h.testDb, capped.walletId)).toBe(money(980));
  });

  it('answers a replayed accepted stake from the ledger after the limit dropped to 0', async () => {
    const replayed = await player({ type: 'loss', amount: '50' });
    const providerRef = ref();
    const first = await moved(stake(replayed.userId, '50', providerRef));
    await replayed.setLimit('0');

    expect(await stake(replayed.userId, '50', providerRef)).toMatchObject({
      ok: true,
      moved: false,
      replayedTransactionId: first.transactionId,
    });
    expect(await betRows(replayed.walletId)).toHaveLength(1);
    expect(await balanceOf(h.testDb, replayed.walletId)).toBe(money(950));
  });

  it('nets a win into its own round and counts a stake as lost until then', async () => {
    const netted = await player({ type: 'loss', amount: '50' });
    const round = ref();
    await moved(stake(netted.userId, '30', round));
    await credit(netted.userId, '20', 'win', round.externalRoundId);

    expect(await refusal(stake(netted.userId, '40.01'))).toMatchObject({ used: 10 });
    await moved(stake(netted.userId, '40'));
  });

  it('lets only one of two stakes racing for the remaining loss through', async () => {
    const racing = await player({ type: 'loss', amount: '50' });

    const results = await Promise.allSettled([
      stake(racing.userId, '30'),
      stake(racing.userId, '30'),
    ]);

    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: expect.objectContaining({ data: refused({ limitType: 'loss' }) }),
    });
    expect(await betRows(racing.walletId)).toHaveLength(1);
    expect(await balanceOf(h.testDb, racing.walletId)).toBe(money(970));
  });

  it('lets exactly three of ten stakes racing for a limit that fits three through', async () => {
    const racing = await player({ type: 'loss', amount: '10' });

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => stake(racing.userId, '3')),
    );

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(3);
    const refusals = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    expect(refusals).toEqual(
      Array.from({ length: 7 }, () =>
        expect.objectContaining({ data: refused({ limitType: 'loss' }) }),
      ),
    );
    expect(await betRows(racing.walletId)).toHaveLength(3);
    expect(await balanceOf(h.testDb, racing.walletId)).toBe(money(991));
  });

  it('converts a stake into the limit currency and refuses without a rate or a currency', async () => {
    const euro = await player({ type: 'loss', amount: '10', currency: 'EUR' });
    await moved(stake(euro.userId, '20'));
    expect(await refusal(stake(euro.userId, '0.02'))).toEqual(
      refused({ limitType: 'loss', currency: 'EUR' }),
    );

    const unpriced = await player({ type: 'loss', amount: '1000', currency: 'GBP' });
    expect(await refusal(stake(unpriced.userId, '1'))).toEqual(
      refused({ limitType: 'loss', currency: 'GBP' }),
    );

    const unpinned = await player({ type: 'loss', amount: '1000', currency: null });
    expect(await refusal(stake(unpinned.userId, '1'))).toEqual(
      refused({ limitType: 'loss', currency: null }),
    );
  });

  it('refuses every stake under a limit of 0, even while the player is net up', async () => {
    const ahead = await player({ type: 'loss', amount: '100' });
    const round = ref();
    await moved(stake(ahead.userId, '10', round));
    await credit(ahead.userId, '50', 'win', round.externalRoundId);
    await ahead.setLimit('0');

    expect(await refusal(stake(ahead.userId, '0.01'))).toMatchObject({
      limitType: 'loss',
      limit: 0,
      used: 0,
    });
  });

  it('refuses at a weekly and a monthly loss limit and names the period', async () => {
    for (const period of ['weekly', 'monthly'] as const) {
      const capped = await player({ type: 'loss', amount: '40', period });
      await moved(stake(capped.userId, '40'));
      expect(await refusal(stake(capped.userId, '0.01'))).toEqual(
        refused({ limitType: 'loss', period }),
      );
    }
  });

  it('refuses at the tighter of a daily and a weekly loss limit', async () => {
    const both = await player(
      { type: 'loss', amount: '50', period: 'daily' },
      { type: 'loss', amount: '20', period: 'weekly' },
    );
    expect(await refusal(stake(both.userId, '20.01'))).toEqual(
      refused({ limitType: 'loss', period: 'weekly' }),
    );
    await moved(stake(both.userId, '20'));
  });

  it('neither deadlocks nor oversells while stakes race limit writes and reconciles', async () => {
    const racing = await player(
      { type: 'loss', amount: '60', period: 'daily' },
      { type: 'loss', amount: '90', period: 'weekly' },
    );
    const rows = await db()
      .select()
      .from(ledgerUserLimit)
      .where(eq(ledgerUserLimit.userId, racing.userId));
    const snapshotAt = (version: number): RgLimitsSnapshot => ({
      userId: racing.userId,
      version,
      limits: rows.map((row) => ({
        limitId: row.limitId,
        type: row.type,
        period: row.period,
        amount: row.amount,
        currency: row.currency,
        changedAt: row.changedAt.toISOString(),
      })),
    });
    const writers = Array.from({ length: 12 }, (_, i) => [
      h.rgLimits.reconcile([snapshotAt(i + 1)]),
      db().transaction((tx) => h.rgLimits.writeFromRemote(snapshotAt(i + 101), tx)),
      db().transaction((tx) => h.rgLimits.write(snapshotAt(i + 201), tx)),
    ]).flat();
    const stakes = Array.from({ length: 12 }, () => stake(racing.userId, '10'));

    const settled = await Promise.allSettled([...writers, ...stakes]);

    expect(
      settled.flatMap((result) =>
        result.status === 'rejected' && !(result.reason instanceof RgLimitExceededError)
          ? [String(result.reason)]
          : [],
      ),
    ).toEqual([]);
    expect(await betRows(racing.walletId)).toHaveLength(6);
    expect(await balanceOf(h.testDb, racing.walletId)).toBe(money(940));
  });

  it('counts only stakes inside the window and gives no offset for a round opened before it', async () => {
    const windowed = await player({ type: 'loss', amount: '50' });
    const old = ref();
    await db()
      .insert(walletTransaction)
      .values({
        walletId: windowed.walletId,
        type: 'bet',
        direction: 'debit',
        amount: '30',
        currency: 'USD',
        status: 'completed',
        ...old,
        createdAt: sql`now() - interval '2 days'`,
      });
    await moved(stake(windowed.userId, '20'));
    await credit(windowed.userId, '20', 'win', old.externalRoundId);

    expect(await refusal(stake(windowed.userId, '30.01'))).toMatchObject({ used: 20 });
    await moved(stake(windowed.userId, '30'));
  });

  it('takes the reference currency from deposit and wager limits, never a loss limit', async () => {
    const referenced = await player(
      { type: 'wager', amount: '100', currency: 'EUR', changedAt: new Date(Date.now() - 60_000) },
      { type: 'loss', amount: '100', currency: 'USD' },
    );

    expect(
      await db().transaction((tx) => h.rgLimits.referenceCurrency(tx, referenced.userId)),
    ).toBe('EUR');
  });
});

describe('a loss limit on sportsbook stakes', () => {
  type Bet = SportsbookReserveArgs['providerBetId'];
  const reserve = (sessionId: SportsbookReserveArgs['sessionId'], stakeAmount: string) =>
    h.ledger.reserve(reserveArgs(sessionId, { stake: stakeAmount, potentialPayout: '100' }));
  const settle = (providerBetId: Bet, result: 'won' | 'lost', payout: string) =>
    h.ledger.settle({ provider: PROVIDER, providerTxId: txId(), providerBetId, result, payout });
  const confirm = (providerBetId: Bet) =>
    h.ledger.confirm({ provider: PROVIDER, providerTxId: txId(), providerBetId });

  it('counts an open stake as lost, frees it on a settled win and takes it back on a reopen', async () => {
    const bettor = await player({ type: 'loss', amount: '50' });
    const open = reserveArgs(bettor.sessionId, { stake: '30', potentialPayout: '100' });
    applied(await h.ledger.reserve(open));

    expect(await reserve(bettor.sessionId, '20.01')).toEqual({
      status: 'refused',
      reason: 'limit',
    });

    applied(await confirm(open.providerBetId));
    applied(await settle(open.providerBetId, 'won', '30'));
    applied(await reserve(bettor.sessionId, '20.01'));

    applied(
      await h.ledger.reopen({
        provider: PROVIDER,
        providerTxId: txId(),
        providerBetId: open.providerBetId,
      }),
    );
    expect(await reserve(bettor.sessionId, '0.01')).toEqual({ status: 'refused', reason: 'limit' });
  });

  it('confirms, settles and cancels the open bets of a player at the limit', async () => {
    const bettor = await player({ type: 'loss', amount: '50' });
    const kept = reserveArgs(bettor.sessionId, { stake: '30', potentialPayout: '100' });
    const dropped = reserveArgs(bettor.sessionId, { stake: '20', potentialPayout: '100' });
    applied(await h.ledger.reserve(kept));
    applied(await h.ledger.reserve(dropped));
    await bettor.setLimit('0');

    applied(await confirm(kept.providerBetId));
    applied(await settle(kept.providerBetId, 'lost', '0'));
    applied(
      await h.ledger.cancel({
        provider: PROVIDER,
        providerTxId: txId(),
        providerBetId: dropped.providerBetId,
        reason: 'rejected',
      }),
    );
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(970));
  });
});

describe('the wager and loss spend of one stake check', () => {
  type Leg = {
    type: 'bet' | 'bet_reversal' | 'win' | 'win_reversal';
    amount: string;
    ago: string;
    round?: string | null;
    currency?: string;
    providerName?: string;
    status?: 'completed' | 'pending';
  };
  const debits = new Set(['bet', 'win_reversal']);
  const periods = ['daily', 'weekly', 'monthly'] as const;
  const kinds = ['wager', 'loss'] as const;

  const play = (walletId: Uuid, legs: Leg[]) =>
    db()
      .insert(walletTransaction)
      .values(
        legs.map((leg) => ({
          walletId,
          type: leg.type,
          direction: debits.has(leg.type) ? ('debit' as const) : ('credit' as const),
          amount: leg.amount,
          currency: leg.currency ?? 'USD',
          status: leg.status ?? ('completed' as const),
          providerName: leg.providerName ?? CASINO,
          providerRefId: randomUUID(),
          externalRoundId: leg.round === undefined ? null : leg.round,
          createdAt: sql`now() - ${leg.ago}::interval`,
        })),
      );

  const round = (...legs: Omit<Leg, 'round'>[]) => {
    const id = randomUUID();
    return legs.map((leg) => ({ ...leg, round: id }));
  };

  const fixture: Leg[] = [
    ...round(
      { type: 'bet', amount: '30', ago: '40 days' },
      { type: 'win', amount: '50', ago: '20 days' },
    ),
    ...round(
      { type: 'bet', amount: '20', ago: '10 days' },
      { type: 'win', amount: '5', ago: '3 days' },
    ),
    ...round(
      { type: 'bet', amount: '10', ago: '2 days' },
      { type: 'win', amount: '25', ago: '1 hour' },
    ),
    ...round(
      { type: 'bet', amount: '40', ago: '30 hours' },
      { type: 'bet_reversal', amount: '40', ago: '20 hours' },
    ),
    ...round(
      { type: 'bet', amount: '15', ago: '1 hour' },
      { type: 'win', amount: '20', ago: '50 minutes' },
      { type: 'win_reversal', amount: '20', ago: '40 minutes' },
    ),
    ...round(
      { type: 'bet', amount: '12', ago: '30 hours' },
      { type: 'bet', amount: '8', ago: '2 hours' },
      { type: 'win', amount: '30', ago: '1 hour' },
    ),
    { type: 'bet', amount: '9', ago: '3 hours' },
    { type: 'win', amount: '7', ago: '3 hours' },
    ...round({ type: 'bet', amount: '6', ago: '5 hours', providerName: PROVIDER }),
    ...round(
      { type: 'bet', amount: '10', ago: '4 hours', currency: 'EUR' },
      { type: 'win', amount: '4', ago: '3 hours', currency: 'EUR' },
    ),
    ...round(
      { type: 'bet', amount: '40', ago: '40 days' },
      { type: 'win', amount: '40', ago: '35 days' },
      { type: 'win_reversal', amount: '40', ago: '1 hour' },
    ),
  ];

  const expected = {
    loss: { daily: 90, weekly: 57, monthly: 72 },
    wager: { daily: 58, weekly: 80, monthly: 100 },
  };

  const check = (userId: Uuid, amount: string) =>
    db().transaction((tx) => h.rgLimits.checkWager(tx, userId, amount, 'USD'));

  let bettor: Awaited<ReturnType<typeof player>>;

  beforeAll(async () => {
    bettor = await player(
      ...kinds.flatMap((type) => periods.map((period) => ({ type, period, amount: '1000' }))),
    );
    await play(bettor.walletId, fixture);
  });

  it('refuses a stake at each limit with the spend that limit reports', async () => {
    const limits = kinds.flatMap((type) => periods.map((period) => ({ type, period })));
    for (const target of limits) {
      for (const { type, period } of limits) {
        const headroom = type === target.type && period === target.period ? 5 : 10;
        await db()
          .update(ledgerUserLimit)
          .set({ amount: String(expected[type][period] + headroom) })
          .where(
            and(
              eq(ledgerUserLimit.userId, bettor.userId),
              eq(ledgerUserLimit.type, type),
              eq(ledgerUserLimit.period, period),
            ),
          );
      }

      expect(await check(bettor.userId, '5')).toEqual({ allowed: true });
      const refused = await check(bettor.userId, '5.01');
      expect({ ...refused, used: 'used' in refused ? Number(refused.used) : null }).toMatchObject({
        allowed: false,
        limitType: target.type,
        period: target.period,
        used: expected[target.type][target.period],
      });
    }
  });

  const windowEdges: Leg[] = [
    ...round(
      { type: 'bet', amount: '100', ago: '26 hours' },
      { type: 'win', amount: '60', ago: '2 hours' },
    ),
    ...round(
      { type: 'bet', amount: '10', ago: '2 days', currency: 'EUR' },
      { type: 'bet', amount: '20', ago: '3 hours' },
      { type: 'win', amount: '15', ago: '2 hours' },
    ),
    ...round(
      { type: 'bet', amount: '50', ago: '8 days' },
      { type: 'bet_reversal', amount: '50', ago: '6 days' },
    ),
    ...round(
      { type: 'bet', amount: '30', ago: '8 days' },
      { type: 'bet', amount: '10', ago: '5 days' },
      { type: 'bet_reversal', amount: '40', ago: '4 days' },
    ),
    ...round(
      { type: 'bet', amount: '8', ago: '31 days', currency: 'EUR' },
      { type: 'win', amount: '30', ago: '10 days', currency: 'EUR' },
      { type: 'win_reversal', amount: '30', ago: '10 hours', currency: 'EUR' },
    ),
    ...round(
      { type: 'bet', amount: '5', ago: '2 days', providerName: PROVIDER },
      { type: 'bet', amount: '7', ago: '5 hours' },
      { type: 'win', amount: '6', ago: '4 hours' },
    ),
    ...round(
      { type: 'bet', amount: '1000', ago: '2 days', status: 'pending' },
      { type: 'bet', amount: '9', ago: '3 hours' },
      { type: 'win', amount: '4', ago: '1 hour' },
    ),
  ];

  const spentAtWindowEdges = {
    wager: { daily: 36, weekly: 171, monthly: 161 },
    loss: { daily: 86, weekly: 146, monthly: 76 },
  };

  it('keeps one answer per window for rounds that cross its edge', async () => {
    const crossing = await player(
      ...kinds.flatMap((type) => periods.map((period) => ({ type, period, amount: '1000000' }))),
    );
    await play(crossing.walletId, windowEdges);

    for (const type of kinds) {
      for (const period of periods) {
        const target = and(
          eq(ledgerUserLimit.userId, crossing.userId),
          eq(ledgerUserLimit.type, type),
          eq(ledgerUserLimit.period, period),
        );
        await db().update(ledgerUserLimit).set({ amount: '0' }).where(target);
        expect(await check(crossing.userId, '0.01')).toEqual({
          allowed: false,
          limitType: type,
          period,
          limit: money(0),
          used: money(spentAtWindowEdges[type][period]),
          currency: 'USD',
        });
        await db().update(ledgerUserLimit).set({ amount: '1000000' }).where(target);
      }
    }
  });

  it('answers one window at a time with the same amounts', async () => {
    const monitored = await player();
    await play(monitored.walletId, windowEdges);
    const now = new Date();

    for (const type of kinds) {
      for (const period of periods) {
        const { from } = periodWindow(period, now);
        expect(await h.rgLimits.spendFor(db(), monitored.userId, type, period, from, 'USD')).toBe(
          money(spentAtWindowEdges[type][period]),
        );
      }
    }
  });

  it('counts a leg on the window start and nets the round it opened', async () => {
    const exact = await player();
    const openedAt = new Date('2026-03-01T00:00:00.000Z');
    const providerRef = { providerName: CASINO, externalRoundId: randomUUID() };
    await db()
      .insert(walletTransaction)
      .values([
        {
          ...providerRef,
          walletId: exact.walletId,
          type: 'bet',
          direction: 'debit',
          amount: '10',
          currency: 'USD',
          status: 'completed',
          providerRefId: randomUUID(),
          createdAt: openedAt,
        },
        {
          ...providerRef,
          walletId: exact.walletId,
          type: 'win',
          direction: 'credit',
          amount: '4',
          currency: 'USD',
          status: 'completed',
          providerRefId: randomUUID(),
          createdAt: new Date('2026-03-01T01:00:00.000Z'),
        },
      ]);
    const lossSince = (from: Date) =>
      h.rgLimits.spendFor(db(), exact.userId, 'loss', 'daily', from, 'USD');

    expect(await lossSince(openedAt)).toBe(money(6));
    expect(Number(await lossSince(new Date(openedAt.getTime() + 1)))).toBe(0);
  });

  it('refuses at the first limit in order when a later window holds a currency with no rate', async () => {
    const unpriced = await player(
      { type: 'wager', period: 'daily', amount: '100' },
      { type: 'wager', period: 'weekly', amount: '200' },
      { type: 'loss', period: 'daily', amount: '5' },
    );
    await play(unpriced.walletId, [
      { type: 'bet', amount: '20', ago: '1 hour' },
      { type: 'bet', amount: '3', ago: '3 days', currency: 'GBP' },
    ]);

    expect(await check(unpriced.userId, '1')).toEqual({
      allowed: false,
      limitType: 'wager',
      period: 'weekly',
      limit: money(200),
      used: money(200),
      currency: 'USD',
    });

    await unpriced.setLimit('20');
    expect(await check(unpriced.userId, '1')).toEqual({
      allowed: false,
      limitType: 'wager',
      period: 'daily',
      limit: money(20),
      used: money(20),
      currency: 'USD',
    });
  });

  it('prices the spend and the stake in the currency of each limit', async () => {
    const mixed = await player(
      { type: 'wager', period: 'daily', amount: '20.5', currency: 'EUR' },
      { type: 'loss', period: 'weekly', amount: '40.5' },
    );
    await play(mixed.walletId, [
      { type: 'bet', amount: '20', ago: '1 hour' },
      { type: 'bet', amount: '10', ago: '2 hours', currency: 'EUR' },
    ]);

    expect(await check(mixed.userId, '0.5')).toEqual({ allowed: true });
    expect(await check(mixed.userId, '1')).toEqual({
      allowed: false,
      limitType: 'loss',
      period: 'weekly',
      limit: money(40.5),
      used: money(40),
      currency: 'USD',
    });
    expect(await check(mixed.userId, '1.01')).toEqual({
      allowed: false,
      limitType: 'wager',
      period: 'daily',
      limit: money(20.5),
      used: money(20),
      currency: 'EUR',
    });
  });

  it('prices the spend with the convert of the operator, not with its quote', async () => {
    const priced = await player({ type: 'wager', period: 'daily', amount: '100' });
    await play(priced.walletId, [{ type: 'bet', amount: '90', ago: '1 hour', currency: 'EUR' }]);
    const converted = async (rate: string | null) => {
      const limits = createLedgerRgLimits(h.testDb.drizzle, {
        getRate: async () => ({ rate: '1.1', asOf: new Date().toISOString() }),
        convert: async (amount) => (rate === null ? null : moneyScaleBy(amount, rate)),
      });
      return db().transaction((tx) => limits.checkWager(tx, priced.userId, '1', 'USD'));
    };

    expect(await converted('1.1')).toEqual({ allowed: true });
    expect(await converted('1.122')).toMatchObject({ allowed: false, used: money(100.98) });
    expect(await converted(null)).toMatchObject({ allowed: false, limitType: 'wager' });
  });

  it('does not lower the loss of other rounds by a round reversed above its stake', async () => {
    const reversed = await player({ type: 'loss', period: 'daily', amount: '8' });
    await play(reversed.walletId, [
      ...round(
        { type: 'bet', amount: '10', ago: '2 hours' },
        { type: 'bet_reversal', amount: '15', ago: '1 hour' },
      ),
      { type: 'bet', amount: '8', ago: '1 hour' },
    ]);

    expect(await check(reversed.userId, '0.01')).toMatchObject({ allowed: false, used: money(8) });
  });

  it('counts deposits per window from their review time in every currency', async () => {
    const depositor = await player(
      ...periods.map((period) => ({ type: 'deposit' as const, period, amount: '1000000' })),
    );
    const deposit = (
      amount: string,
      ago: string,
      extra: Partial<typeof walletTransaction.$inferInsert> = {},
    ) => ({
      walletId: depositor.walletId,
      type: 'deposit' as const,
      direction: 'credit' as const,
      amount,
      currency: 'USD',
      status: 'completed' as const,
      providerName: CASINO,
      providerRefId: randomUUID(),
      createdAt: sql`now() - ${ago}::interval`,
      ...extra,
    });
    await db()
      .insert(walletTransaction)
      .values([
        deposit('10', '2 hours'),
        deposit('20', '3 hours', { status: 'pending' }),
        deposit('40', '1 hour', { status: 'failed' }),
        deposit('15', '2 days', { currency: 'EUR' }),
        deposit('50', '40 days', { reviewedAt: new Date(Date.now() - 5 * 3_600_000) }),
        deposit('70', '10 days'),
      ]);

    for (const [period, used] of Object.entries({ daily: 1080, weekly: 1110, monthly: 1180 })) {
      const target = and(
        eq(ledgerUserLimit.userId, depositor.userId),
        sql`${ledgerUserLimit.period} = ${period}`,
      );
      await db().update(ledgerUserLimit).set({ amount: '0' }).where(target);
      expect(
        await db().transaction((tx) => h.rgLimits.checkDeposit(tx, depositor.userId, '1', 'USD')),
      ).toEqual({
        allowed: false,
        limitType: 'deposit',
        period,
        limit: money(0),
        used: money(used),
        currency: 'USD',
      });
      await db().update(ledgerUserLimit).set({ amount: '1000000' }).where(target);
    }
  });

  it('needs no rate for a currency the player only won in', async () => {
    const winner = await player({ type: 'wager', amount: '100' }, { type: 'loss', amount: '100' });
    await play(winner.walletId, [{ type: 'win', amount: '3', ago: '1 hour', currency: 'GBP' }]);

    expect(await check(winner.userId, '5')).toEqual({ allowed: true });
  });

  it('refuses a stake while a currency the player lost in has no rate', async () => {
    const loser = await player({ type: 'loss', amount: '100' });
    await play(loser.walletId, [{ type: 'bet', amount: '3', ago: '1 hour', currency: 'GBP' }]);

    expect(await check(loser.userId, '5')).toEqual({
      allowed: false,
      limitType: 'loss',
      period: 'daily',
      limit: '100.000000000000000000',
      used: '100.000000000000000000',
      currency: 'USD',
    });
  });

  it('needs no rate for a currency whose bets were all reversed', async () => {
    const settled = await player({ type: 'wager', amount: '100' }, { type: 'loss', amount: '100' });
    await play(settled.walletId, [
      ...round(
        { type: 'bet', amount: '3', ago: '1 hour', currency: 'GBP' },
        { type: 'bet_reversal', amount: '3', ago: '50 minutes', currency: 'GBP' },
      ),
    ]);

    expect(await check(settled.userId, '5')).toEqual({ allowed: true });
  });

  it('needs no rate for a currency the player won back inside the round it bet in', async () => {
    const even = await player({ type: 'loss', amount: '100' });
    await play(
      even.walletId,
      round(
        { type: 'bet', amount: '4', ago: '1 hour', currency: 'GBP' },
        { type: 'win', amount: '4', ago: '50 minutes', currency: 'GBP' },
      ),
    );

    expect(await check(even.userId, '5')).toEqual({ allowed: true });
  });

  it('reports a currency with no spend as 0 and still refuses to price one with spend', async () => {
    const mixed = await player();
    await play(mixed.walletId, [{ type: 'win', amount: '3', ago: '1 hour', currency: 'GBP' }]);
    const spend = (type: 'wager' | 'loss') =>
      db().transaction((tx) =>
        h.rgLimits.spendFor(
          tx,
          mixed.userId,
          type,
          'daily',
          new Date(Date.now() - 86_400_000),
          'USD',
        ),
      );

    expect(Number(await spend('loss'))).toBe(0);
    await play(mixed.walletId, [{ type: 'bet', amount: '1', ago: '30 minutes', currency: 'GBP' }]);
    await expect(spend('wager')).rejects.toBeInstanceOf(RgRateUnavailableError);
  });

  it('still prices a deposit in a currency with no rate as unavailable', async () => {
    const depositor = await player({ type: 'deposit', amount: '100' });
    await db().insert(walletTransaction).values({
      walletId: depositor.walletId,
      type: 'deposit',
      direction: 'credit',
      amount: '10',
      currency: 'GBP',
      status: 'completed',
      providerName: CASINO,
      providerRefId: randomUUID(),
    });

    expect(
      await db().transaction((tx) => h.rgLimits.checkDeposit(tx, depositor.userId, '5', 'USD')),
    ).toMatchObject({ allowed: false, limitType: 'deposit', currency: 'USD' });
  });
});
