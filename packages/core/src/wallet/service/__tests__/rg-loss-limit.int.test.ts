import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RgLimitExceededError,
  type RgLimitExceededData,
  type RgLimitsSnapshot,
  type SportsbookReserveArgs,
  type Uuid,
} from '@openora/core/contracts';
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

    expect(await refusal(stake(reached.userId, '0.01'))).toEqual({
      reason: 'wager_limit_exceeded',
      limitType: 'loss',
      period: 'daily',
      limit: 50,
      used: 50,
      currency: 'USD',
    });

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

  it('never refuses a win or a bet reversal, and leaves deposits to the deposit limit', async () => {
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
    expect(
      await db().transaction((tx) => h.rgLimits.checkDeposit(tx, capped.userId, '500', 'USD')),
    ).toEqual({ allowed: true });
    expect(await refusal(stake(capped.userId, '0.01'))).toEqual(
      refused({ limitType: 'loss', used: 20 }),
    );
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
