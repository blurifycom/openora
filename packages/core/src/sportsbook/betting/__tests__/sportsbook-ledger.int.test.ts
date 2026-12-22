import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  sportsbookBet,
  sportsbookBetTransaction,
  sportsbookPlayerRestriction,
  sportsbookPlayerDebt,
} from '../schema/index.js';
import { collectSportsbookDebt } from '../service/debt/collect-sportsbook-debt.js';
import { writeOffSportsbookDebt } from '../service/debt/write-off-sportsbook-debt.js';
import {
  PROVIDER,
  ledgerPlayEligibility,
  applied,
  balanceOf,
  bootLedger,
  money,
  reserveArgs,
  seedBettor,
  sportsbookWalletRows,
  txId,
  type LedgerHarness,
} from '../../../testing/sportsbook-ledger-harness.js';

let h: LedgerHarness;

beforeAll(async () => {
  h = await bootLedger();
}, 120_000);

afterAll(() => h.testDb.drop());

const db = () => h.testDb.drizzle.db;

const betRows = (providerBetId: string) =>
  db().select().from(sportsbookBet).where(eq(sportsbookBet.providerBetId, providerBetId));

const txRows = (providerBetId: string) =>
  db()
    .select()
    .from(sportsbookBetTransaction)
    .where(eq(sportsbookBetTransaction.providerBetId, providerBetId));

async function placed(amount = '100', overrides: Parameters<typeof reserveArgs>[1] = {}) {
  const bettor = await seedBettor(h.testDb, amount);
  const args = reserveArgs(bettor.sessionId, overrides);
  const outcome = applied(await h.ledger.reserve(args));
  if (outcome.betId === null) {
    throw new Error('the reserve left no bet');
  }
  return { bettor, args, betId: outcome.betId };
}

async function accepted(amount = '100', overrides: Parameters<typeof reserveArgs>[1] = {}) {
  const bet = await placed(amount, overrides);
  applied(
    await h.ledger.confirm({
      provider: PROVIDER,
      providerTxId: txId(),
      providerBetId: bet.args.providerBetId,
    }),
  );
  return bet;
}

const settle = (
  providerBetId: string,
  result: 'won' | 'lost' | 'void',
  payout: string,
  providerTxId = txId(),
) => h.ledger.settle({ provider: PROVIDER, providerTxId, providerBetId, result, payout });

describe('sportsbook settlement', () => {
  it('reserve for a restricted or closed player is refused', async () => {
    const restricted = await seedBettor(h.testDb, '100');
    await db()
      .insert(sportsbookPlayerRestriction)
      .values({ userId: restricted.userId, reason: 'review', restrictedBy: restricted.userId });
    const restrictedArgs = reserveArgs(restricted.sessionId);
    expect(await h.ledger.reserve(restrictedArgs)).toEqual({
      status: 'refused',
      reason: 'sportsbook_restricted',
    });

    const closed = await seedBettor(h.testDb, '100');
    await db()
      .update(ledgerPlayEligibility)
      .set({ status: 'closed' })
      .where(eq(ledgerPlayEligibility.userId, closed.userId));
    const closedArgs = reserveArgs(closed.sessionId);
    expect(await h.ledger.reserve(closedArgs)).toEqual({
      status: 'refused',
      reason: 'account_closed',
    });

    for (const [bettor, args] of [
      [restricted, restrictedArgs],
      [closed, closedArgs],
    ] as const) {
      expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(100));
      expect(await sportsbookWalletRows(h.testDb, bettor.walletId)).toHaveLength(0);
      expect(await betRows(args.providerBetId)).toHaveLength(0);
    }
  });

  it('a repeated cancel with the same request id credits nothing more', async () => {
    const { bettor, args } = await placed('100');
    const cancelTx = txId();
    const cancel = () =>
      h.ledger.cancel({
        provider: PROVIDER,
        providerTxId: cancelTx,
        providerBetId: args.providerBetId,
        reason: 'rejected',
      });
    applied(await cancel());
    const walletAfterFirst = await sportsbookWalletRows(h.testDb, bettor.walletId);

    const outcomes = await Promise.all([cancel(), cancel()]);

    expect(outcomes.map((o) => o.status)).toEqual(['replayed', 'replayed']);
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(100));
    expect(await sportsbookWalletRows(h.testDb, bettor.walletId)).toEqual(walletAfterFirst);
    expect((await txRows(args.providerBetId)).filter((t) => t.kind === 'cancel')).toHaveLength(1);
    expect(await betRows(args.providerBetId)).toMatchObject([{ status: 'cancelled' }]);
  });

  it('a repeated settle with the same fingerprint returns the stored outcome and writes nothing', async () => {
    const { bettor, args } = await accepted('100');
    const settleTx = txId();
    const first = applied(await settle(args.providerBetId, 'won', '25', settleTx));
    const walletRows = await sportsbookWalletRows(h.testDb, bettor.walletId);
    const txBefore = await txRows(args.providerBetId);

    const repeats = await Promise.all([
      settle(args.providerBetId, 'won', '25', settleTx),
      settle(args.providerBetId, 'won', '25', settleTx),
    ]);

    for (const repeat of repeats) {
      expect(repeat).toEqual({ ...first, status: 'replayed' });
    }
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(115));
    expect(await sportsbookWalletRows(h.testDb, bettor.walletId)).toEqual(walletRows);
    expect(await txRows(args.providerBetId)).toEqual(txBefore);
  });

  it('void restores the stake once and a second void changes nothing', async () => {
    const { bettor, args } = await accepted('100');

    const first = applied(await settle(args.providerBetId, 'void', '10'));
    expect(first).toMatchObject({ betStatus: 'settled', balance: money(100) });
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(100));
    const walletRows = await sportsbookWalletRows(h.testDb, bettor.walletId);
    const txBefore = await txRows(args.providerBetId);

    const second = await settle(args.providerBetId, 'void', '10');

    expect(second.status).toBe('refused');
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(100));
    expect(await sportsbookWalletRows(h.testDb, bettor.walletId)).toEqual(walletRows);
    expect(await txRows(args.providerBetId)).toEqual(txBefore);
  });

  it('reopen of a settled bet reverses the payout and returns the bet to accepted', async () => {
    const { bettor, args, betId } = await accepted('100');
    applied(await settle(args.providerBetId, 'won', '25'));
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(115));
    const reopenTx = txId();

    const reopened = applied(
      await h.ledger.reopen({
        provider: PROVIDER,
        providerTxId: reopenTx,
        providerBetId: args.providerBetId,
      }),
    );

    expect(reopened).toMatchObject({ betId, betStatus: 'accepted', balance: money(90) });
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(90));
    expect((await betRows(args.providerBetId))[0]?.status).toBe('accepted');
    const again = await h.ledger.reopen({
      provider: PROVIDER,
      providerTxId: reopenTx,
      providerBetId: args.providerBetId,
    });
    expect(again.status).toBe('replayed');
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(90));
    const resettled = applied(await settle(args.providerBetId, 'won', '30'));
    expect(resettled.balance).toBe(money(120));
  });

  it('settling a bet that was never reserved is refused', async () => {
    const providerBetId = `bet-${txId()}`;

    const outcome = await settle(providerBetId, 'won', '25');

    expect(outcome.status).toBe('refused');
    expect(await betRows(providerBetId)).toHaveLength(0);
    expect(await txRows(providerBetId)).toHaveLength(0);
  });

  it('two concurrent settles of one bet credit the payout exactly once', async () => {
    const { bettor, args } = await accepted('100');

    const outcomes = await Promise.all([
      settle(args.providerBetId, 'won', '25'),
      settle(args.providerBetId, 'won', '25'),
      settle(args.providerBetId, 'won', '25'),
    ]);

    expect(outcomes.filter((o) => o.status === 'applied')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'refused')).toHaveLength(2);
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(115));
    const payouts = (await sportsbookWalletRows(h.testDb, bettor.walletId)).filter(
      (r) => r.amount === money(25),
    );
    expect(payouts).toHaveLength(1);
    expect((await txRows(args.providerBetId)).filter((t) => t.kind === 'settle')).toHaveLength(1);
  });

  it('collects only available funds after a reopen and writes off the rest without another transfer', async () => {
    const { bettor, args } = await accepted('100', { potentialPayout: '50' });
    applied(await settle(args.providerBetId, 'won', '50'));
    applied(
      await h.ledger.reserve(
        reserveArgs(bettor.sessionId, { stake: '130', potentialPayout: '200' }),
      ),
    );
    applied(
      await h.ledger.reopen({
        provider: PROVIDER,
        providerTxId: txId(),
        providerBetId: args.providerBetId,
      }),
    );
    const [debt] = await db()
      .select()
      .from(sportsbookPlayerDebt)
      .where(eq(sportsbookPlayerDebt.userId, bettor.userId));
    if (!debt) {
      throw new Error('Reopening the winning bet left no debt');
    }
    expect(debt.outstanding).toBe(money(40));
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(0));

    await db().transaction((tx) =>
      h.walletCommands.credit(tx, {
        userId: bettor.userId,
        amount: '15',
        currency: 'USD',
        type: 'manual_credit',
      }),
    );
    const actor = { userId: bettor.userId, role: 'admin', ip: null, userAgent: null };
    const request = { idempotencyKey: randomUUID() };
    const collected = await collectSportsbookDebt(h.debts, debt.id, request, actor);
    expect(collected).toMatchObject({ collected: money(15), outstanding: money(25) });
    const afterCollect = await sportsbookWalletRows(h.testDb, bettor.walletId);
    expect(await collectSportsbookDebt(h.debts, debt.id, request, actor)).toEqual(collected);
    expect(await sportsbookWalletRows(h.testDb, bettor.walletId)).toEqual(afterCollect);
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(0));
    expect(
      await db().select().from(sportsbookPlayerDebt).where(eq(sportsbookPlayerDebt.id, debt.id)),
    ).toMatchObject([{ outstanding: money(25) }]);

    const beforeWriteOff = await sportsbookWalletRows(h.testDb, bettor.walletId);
    const writtenOff = await writeOffSportsbookDebt(
      h.debts,
      debt.id,
      {
        idempotencyKey: randomUUID(),
        reason: 'Remaining shortfall reviewed by staff',
      },
      actor,
    );
    expect(writtenOff).toMatchObject({ outstanding: money(0), writtenOff: money(25) });
    expect(
      await db().select().from(sportsbookPlayerDebt).where(eq(sportsbookPlayerDebt.id, debt.id)),
    ).toMatchObject([{ outstanding: money(0) }]);
    expect(await sportsbookWalletRows(h.testDb, bettor.walletId)).toEqual(beforeWriteOff);
    expect(await balanceOf(h.testDb, bettor.walletId)).toBe(money(0));
  });
});
