import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RgLimitExceededError,
  WalletCommandAmountError,
  WalletReplayMismatchError,
  type RgLimitsSnapshot,
  type Uuid,
} from '@openora/core/contracts';
import {
  balanceOf,
  bootLedger,
  money,
  seedBettor,
  type LedgerHarness,
} from '../../../testing/sportsbook-ledger-harness.js';
import { ledgerUserLimit, walletTransaction } from '../../schema/index.js';

let h: LedgerHarness;

beforeAll(async () => {
  h = await bootLedger();
}, 120_000);

afterAll(() => h.testDb.drop());

const db = () => h.testDb.drizzle.db;

type Limit = { period: 'daily' | 'weekly' | 'monthly'; amount: string; type?: 'loss' | 'wager' };

async function player(...limits: Limit[]) {
  const bettor = await seedBettor(h.testDb, '1000');
  if (limits.length > 0) {
    await db()
      .insert(ledgerUserLimit)
      .values(
        limits.map((limit) => ({
          limitId: randomUUID(),
          userId: bettor.userId,
          type: limit.type ?? ('loss' as const),
          period: limit.period,
          amount: limit.amount,
          currency: 'USD',
          changedAt: new Date(),
        })),
      );
  }
  return bettor;
}

const ref = () => ({
  providerName: 'casino-int',
  providerRefId: randomUUID(),
  externalRoundId: randomUUID(),
});

const stake = (userId: Uuid, amount: string, providerRef = ref()) =>
  db().transaction((tx) =>
    h.walletCommands.debit(tx, { userId, amount, currency: 'USD', type: 'bet', providerRef }),
  );

const betRows = (walletId: Uuid) =>
  db()
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .where(and(eq(walletTransaction.walletId, walletId), eq(walletTransaction.type, 'bet')));

const refusalOf = async (outcome: Promise<unknown>) => {
  const error = await outcome.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(RgLimitExceededError);
  return (error as RgLimitExceededError).data;
};

describe('a loss limit under attack', () => {
  it('refuses against a weekly and a monthly loss limit and names the period', async () => {
    const weekly = await player({ period: 'weekly', amount: '40' });
    await stake(weekly.userId, '40');
    expect(await refusalOf(stake(weekly.userId, '0.01'))).toMatchObject({
      limitType: 'loss',
      period: 'weekly',
    });

    const monthly = await player({ period: 'monthly', amount: '40' });
    await stake(monthly.userId, '40');
    expect(await refusalOf(stake(monthly.userId, '0.01'))).toMatchObject({
      limitType: 'loss',
      period: 'monthly',
    });
  });

  it('refuses on the tighter of a daily and a weekly loss limit', async () => {
    const both = await player(
      { period: 'daily', amount: '50' },
      { period: 'weekly', amount: '20' },
    );
    expect(await refusalOf(stake(both.userId, '20.01'))).toMatchObject({ limitType: 'loss' });
    await stake(both.userId, '20');
    expect(await refusalOf(stake(both.userId, '0.01'))).toMatchObject({ period: 'weekly' });
  });

  it('moves no money for a zero or negative stake and does not turn it into a credit', async () => {
    const capped = await player({ period: 'daily', amount: '50' });
    await stake(capped.userId, '50');

    for (const amount of ['0', '-5']) {
      await expect(stake(capped.userId, amount)).rejects.toBeInstanceOf(WalletCommandAmountError);
    }

    expect(await balanceOf(h.testDb, capped.walletId)).toBe(money(950));
    expect(await betRows(capped.walletId)).toHaveLength(1);
  });

  it('answers a replay of the same providerRef with a different amount without a second debit', async () => {
    const replayed = await player({ period: 'daily', amount: '50' });
    const providerRef = ref();
    const first = await stake(replayed.userId, '50', providerRef);

    await expect(stake(replayed.userId, '60', providerRef)).rejects.toBeInstanceOf(
      WalletReplayMismatchError,
    );
    expect(await betRows(replayed.walletId)).toHaveLength(1);
    expect(await balanceOf(h.testDb, replayed.walletId)).toBe(money(950));
    expect(first).toMatchObject({ ok: true, moved: true });
  });

  it('answers a replay of an accepted stake from the ledger while the player sits at the limit', async () => {
    const atLimit = await player({ period: 'daily', amount: '50' });
    const providerRef = ref();
    const first = await stake(atLimit.userId, '50', providerRef);

    expect(await stake(atLimit.userId, '50', providerRef)).toMatchObject({
      ok: true,
      moved: false,
      replayedTransactionId: first.ok && first.moved ? first.transactionId : undefined,
    });
    expect(await betRows(atLimit.walletId)).toHaveLength(1);
  });

  it('neither deadlocks nor oversells while stakes race limit writes and reconciles', async () => {
    const racing = await player(
      { period: 'daily', amount: '60' },
      { period: 'weekly', amount: '90' },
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
    const writers = Array.from({ length: 12 }, (_, i) => {
      const version = i + 1;
      return [
        h.rgLimits.reconcile([snapshotAt(version)]),
        db().transaction((tx) => h.rgLimits.writeFromRemote(snapshotAt(version + 100), tx)),
        db().transaction((tx) => h.rgLimits.write(snapshotAt(version + 200), tx)),
      ];
    }).flat();
    const stakes = Array.from({ length: 12 }, () => stake(racing.userId, '10'));

    const settled = await Promise.allSettled([...writers, ...stakes]);

    const failures = settled.flatMap((result) =>
      result.status === 'rejected' && !(result.reason instanceof RgLimitExceededError)
        ? [String(result.reason)]
        : [],
    );
    expect(failures).toEqual([]);
    expect((await betRows(racing.walletId)).length).toBe(6);
    expect(await balanceOf(h.testDb, racing.walletId)).toBe(money(940));
  });
});
