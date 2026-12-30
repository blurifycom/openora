import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WagerTrackingCommands } from '@openora/core/contracts';
import { MONEY_ZERO, moneyAdd, moneyFloorToScale, moneySubtract } from '@openora/core/server';
import { walletTransaction } from '@openora/core/wallet/schema';
import {
  createCasinoLedger,
  seedCasinoGrant,
  seedCasinoRound,
} from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { promoGrant, promoGrantEntry, promoGrantRound } from '../schema/index.js';
import { GrantLifecycleService } from '../service/grant-lifecycle.service.js';

let db: TestDb;
let harness: ReturnType<typeof createCasinoLedger>;
let lifecycle: GrantLifecycleService;
const tracked: { userId: string; kind: 'reversal' | 'win'; realAmount: string }[] = [];

const wagerTracking: WagerTrackingCommands = {
  recordWager: async () => [],
  reverseWager: async (_tx, { userId, realAmount }) => {
    tracked.push({ userId, kind: 'reversal', realAmount });
  },
  recordWin: async (_tx, { userId, realAmount }) => {
    tracked.push({ userId, kind: 'win', realAmount });
  },
};

beforeAll(async () => {
  db = await createTestDb();
  harness = createCasinoLedger(db, { wagerTracking });
  lifecycle = new GrantLifecycleService(db.drizzle, harness.audit, harness.events, {
    isRestricted: async () => false,
  });
});

afterAll(async () => db?.drop());

const cents = (amount: string) => moneyFloorToScale(moneyAdd(amount, '0.005'), 2);

async function dropLedgerReferences(
  grantId: string,
  { keepReversals }: { keepReversals: boolean },
) {
  await db.drizzle.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    if (!keepReversals) {
      await tx.execute(
        sql`delete from promo_grant_entry where grant_id = ${grantId} and type = 'reversal'`,
      );
    }
    await tx.execute(
      sql`update promo_grant_entry set wallet_transaction_id = null where grant_id = ${grantId}`,
    );
  });
}

async function dropClosedReturns(grantId: string) {
  await db.drizzle.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`delete from promo_grant_entry where grant_id = ${grantId} and type = 'convert' and external_round_id is not null`,
    );
  });
}

async function dropZeroReversals(grantId: string) {
  await db.drizzle.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`delete from promo_grant_entry where grant_id = ${grantId} and type = 'reversal' and bonus_amount = 0 and real_amount = 0`,
    );
  });
}

async function setReturned(grantId: string, type: 'forfeit' | 'reversal', amount: string) {
  const column = sql.identifier(type === 'forfeit' ? 'real_amount' : 'bonus_amount');
  await db.drizzle.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(
      sql`update promo_grant_entry set ${column} = ${amount} where grant_id = ${grantId} and type = ${type} and external_round_id is not null`,
    );
    await tx.execute(
      sql`update promo_grant set bonus_balance = (select sum(bonus_amount) from promo_grant_entry where grant_id = ${grantId}) where id = ${grantId}`,
    );
  });
}

async function addOlderReversal(grantId: string, betId: string, bonusAmount: string) {
  const [refund] = await db.drizzle.db
    .select()
    .from(walletTransaction)
    .where(eq(walletTransaction.reversedTransactionId, betId));
  if (!refund) {
    throw new Error('Missing refund');
  }
  await db.drizzle.db.transaction(async (tx) => {
    const [grant] = await tx
      .update(promoGrant)
      .set({ bonusBalance: sql`${promoGrant.bonusBalance} + ${bonusAmount}::numeric` })
      .where(eq(promoGrant.id, grantId))
      .returning();
    if (!grant) {
      throw new Error('Missing grant');
    }
    await tx.insert(promoGrantEntry).values({
      grantId,
      userId: grant.userId,
      currency: grant.currency,
      type: 'reversal',
      bonusAmount,
      balanceAfter: grant.bonusBalance,
      providerName: refund.providerName,
      externalRoundId: refund.externalRoundId,
      createdAt: refund.createdAt,
    });
  });
}

async function setProgress(grantId: string, kind: 'pending' | 'credited', amount: string) {
  await db.drizzle.db.transaction(async (tx) => {
    const isPending = kind === 'pending';
    const [round] = await tx
      .update(promoGrantRound)
      .set(isPending ? { progressPending: amount, settledAt: null } : { settledAt: new Date() })
      .where(eq(promoGrantRound.grantId, grantId))
      .returning();
    if (!round) {
      throw new Error('Missing round');
    }
    if (isPending) {
      return;
    }
    const [grant] = await tx
      .update(promoGrant)
      .set({ wageringProgress: amount })
      .where(eq(promoGrant.id, grantId))
      .returning();
    await tx.insert(promoGrantEntry).values({
      grantId,
      userId: round.userId,
      currency: round.currency,
      type: 'progress',
      bonusAmount: '0',
      wageringDelta: amount,
      balanceAfter: grant?.bonusBalance ?? '0',
      providerName: round.providerName,
      externalRoundId: round.externalRoundId,
    });
  });
}

async function dropNamedBet(betId: string) {
  await db.drizzle.db.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx
      .update(walletTransaction)
      .set({ reversedTransactionId: null })
      .where(eq(walletTransaction.reversedTransactionId, betId));
  });
}

async function openRound(cash: string) {
  const { base, balance, moves } = await seedCasinoRound(db, cash);
  const grants: Awaited<ReturnType<typeof seedCasinoGrant>>[] = [];
  const { providerName, userId, externalRoundId, currency } = base;

  const funds = async () => {
    const rows = await Promise.all(grants.map((grant) => grant.row()));
    return {
      cash: cents((await balance()) ?? MONEY_ZERO),
      bonus: cents(rows.reduce((sum, row) => moneyAdd(sum, row.bonusBalance), MONEY_ZERO)),
    };
  };
  const forfeited = async () => {
    const entries = (await Promise.all(grants.map((grant) => grant.entries()))).flat();
    return entries
      .filter(({ type, externalRoundId: round }) => type === 'forfeit' && round !== null)
      .reduce((sum, entry) => moneyAdd(sum, entry.realAmount), MONEY_ZERO);
  };
  const exact = async () => {
    const rows = await Promise.all(grants.map((grant) => grant.row()));
    return rows.reduce(
      (sum, row) => moneyAdd(sum, row.bonusBalance),
      moneyAdd((await balance()) ?? MONEY_ZERO, await forfeited()),
    );
  };
  const paying = async <T>(amount: string, pay: () => Promise<T>) => {
    const before = await exact();
    const outcome = await pay();
    expect(cents(moneySubtract(await exact(), before))).toBe(cents(amount));
    expect(moneySubtract(moneySubtract(await exact(), before), amount)).toBe(
      moneySubtract('1', '1'),
    );
    return outcome;
  };

  return {
    base,
    moves,
    funds,
    paying,
    forfeited: async () => cents(await forfeited()),
    tracked: () =>
      tracked
        .filter((call) => call.userId === userId)
        .map(({ kind, realAmount }) => ({ kind, realAmount: cents(realAmount) })),
    grant: async (contributionPercent?: string, maxBet?: string, wageringMultiplier?: string) => {
      const grant = await seedCasinoGrant(db, harness.grants, {
        userId,
        contributionPercent,
        maxBet,
        wageringMultiplier,
      });
      grants.push(grant);
      return grant;
    },
    bet: async (amount: string) => {
      const providerRefId = randomUUID();
      const outcome = await harness.api.bet({ ...base, amount, providerRefId });
      expect(outcome).toMatchObject({ status: 'applied' });
      const [row] = (await moves()).filter((move) => move.providerRefId === providerRefId);
      return { ref: providerRefId, id: row?.id ?? '' };
    },
    rollback: (targetRefId: string, amount: string, providerRefId = randomUUID()) =>
      paying(amount, () =>
        harness.api.reverse({
          providerName,
          userId,
          gameId: base.gameId,
          externalRoundId,
          targetRefId,
          providerRefId,
        }),
      ),
    refund: (amount: string, reversesTransactionId?: string, beforeCredit = async () => {}) =>
      db.drizzle.db.transaction(async (tx) => {
        await tx.execute(sql`select now()`);
        await beforeCredit();
        return harness.commands.credit(tx, {
          userId,
          amount,
          currency,
          type: 'bet_reversal',
          providerRef: { providerName, externalRoundId, providerRefId: randomUUID() },
          reversesTransactionId,
        });
      }),
    refundTogether: (amount: string, betIds: readonly string[]) =>
      db.drizzle.db.transaction(async (tx) => {
        for (const reversesTransactionId of betIds) {
          await harness.commands.credit(tx, {
            userId,
            amount,
            currency,
            type: 'bet_reversal',
            providerRef: { providerName, externalRoundId, providerRefId: randomUUID() },
            reversesTransactionId,
          });
        }
      }),
    drainCash: (amount: string) =>
      db.drizzle.db.transaction((tx) =>
        harness.commands.debit(tx, { userId, amount, currency, type: 'manual_debit' }),
      ),
    topUp: (amount: string) =>
      db.drizzle.db.transaction((tx) =>
        harness.commands.credit(tx, { userId, amount, currency, type: 'manual_credit' }),
      ),
    takeBackRefund: (amount: string) =>
      db.drizzle.db.transaction(async (tx) => {
        const providerRefId = randomUUID();
        await harness.commands.correctionDebit(tx, {
          userId,
          amount,
          currency,
          type: 'bet',
          providerRef: { providerName, externalRoundId, providerRefId },
        });
        const [row] = await tx
          .select({ id: walletTransaction.id })
          .from(walletTransaction)
          .where(eq(walletTransaction.providerRefId, providerRefId));
        return row?.id;
      }),
    win: (amount: string, { isFinal = false, providerRefId = randomUUID() } = {}) =>
      harness.api.win({ ...base, amount, isFinal, providerRefId }),
  };
}

const applied = { status: 'applied' };
const paid = { ok: true, moved: true };

describe('a round holding several stakes', () => {
  it('refunds a cash stake placed before the grant when a bonus stake followed it', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    const grant = await round.grant();
    await round.bet('10');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

    expect(await round.rollback(own.ref, '100')).toMatchObject(applied);

    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
    expect((await grant.entries()).filter(({ type }) => type === 'reversal')).toEqual([]);
    expect(round.tracked()).toEqual([{ kind: 'reversal', realAmount: '100.00' }]);
  });

  it('refunds a cash stake placed before the grant when a cash stake followed it', async () => {
    const round = await openRound('110');
    const own = await round.bet('100');
    await round.grant();
    await round.bet('10');

    expect(await round.rollback(own.ref, '100')).toMatchObject(applied);

    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '10.00' });
  });

  it('splits a win over the cash and the bonus that staked it', async () => {
    const round = await openRound('100');
    await round.bet('100');
    const grant = await round.grant();
    await round.bet('10');

    expect(await round.paying('200', () => round.win('200'))).toMatchObject(applied);

    expect(await round.funds()).toEqual({ cash: '181.82', bonus: '18.18' });
    const wins = (await grant.entries()).filter(({ type }) => type === 'win');
    expect(
      wins.map(({ bonusAmount, realAmount }) => [cents(bonusAmount), cents(realAmount)]),
    ).toEqual([['18.18', '0.00']]);
    const moves = (await round.moves()).filter(({ type }) => type === 'win');
    expect(moves.map(({ realShare }) => realShare && cents(realShare))).toEqual(['181.82']);
    expect(round.tracked()).toEqual([{ kind: 'win', realAmount: '181.82' }]);
  });

  it('pays a win that lands after every stake was rolled back to the funds that staked it', async () => {
    const cash = await openRound('100');
    await cash.grant();
    const own = await cash.bet('100');
    await cash.rollback(own.ref, '100');
    expect(await cash.paying('40', () => cash.win('40'))).toMatchObject(applied);
    expect(await cash.funds()).toEqual({ cash: '140.00', bonus: '10.00' });

    const mixed = await openRound('30');
    const first = await mixed.bet('30');
    await mixed.grant();
    const second = await mixed.bet('10');
    await mixed.rollback(first.ref, '30');
    await mixed.rollback(second.ref, '10');
    expect(await mixed.paying('40', () => mixed.win('40'))).toMatchObject(applied);
    expect(await mixed.funds()).toEqual({ cash: '60.00', bonus: '20.00' });
  });

  it('refunds a cash stake that an active grant did not track', async () => {
    const round = await openRound('100');
    const grant = await round.grant('0');
    const own = await round.bet('100');
    expect((await grant.entries()).filter(({ type }) => type === 'stake')).toEqual([]);
    await round.bet('10');

    expect(await round.rollback(own.ref, '100')).toMatchObject(applied);

    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
  });

  it('counts every cash stake placed before the grant', async () => {
    const round = await openRound('60');
    const first = await round.bet('10');
    await round.bet('20');
    await round.bet('30');
    await round.grant();
    const bonus = await round.bet('10');

    expect(await round.paying('140', () => round.win('140'))).toMatchObject(applied);
    expect(await round.funds()).toEqual({ cash: '120.00', bonus: '20.00' });

    await round.rollback(bonus.ref, '10');
    expect(await round.funds()).toEqual({ cash: '120.00', bonus: '30.00' });
    await round.rollback(first.ref, '10');
    expect(await round.funds()).toEqual({ cash: '130.00', bonus: '30.00' });
  });

  it('returns each stake once when both are rolled back, in either order', async () => {
    for (const reversed of [false, true]) {
      const round = await openRound('100');
      const own = { ...(await round.bet('100')), amount: '100' };
      const grant = await round.grant();
      const bonus = { ...(await round.bet('10')), amount: '10' };
      for (const { ref, amount } of reversed ? [bonus, own] : [own, bonus]) {
        expect(await round.rollback(ref, amount)).toMatchObject(applied);
      }

      expect(await round.funds()).toEqual({ cash: '100.00', bonus: '10.00' });
      expect(await grant.row()).toMatchObject({ status: 'active' });
      expect(cents((await grant.row()).wageringProgress)).toBe('0.00');
      expect(await round.refund('1')).toMatchObject({ ok: false });
    }
  });

  it('splits a partial refund by the funds of the stake it names', async () => {
    const round = await openRound('105');
    const own = await round.bet('100');
    await round.grant();
    const mixed = await round.bet('10');

    expect(await round.paying('4', () => round.refund('4', mixed.id))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '2.00', bonus: '7.00' });
    expect(await round.paying('40', () => round.refund('40', own.id))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '42.00', bonus: '7.00' });
  });

  it('matches a refund that names no stake to the oldest open stake of that amount', async () => {
    const round = await openRound('60');
    await round.bet('10');
    await round.grant();
    await round.bet('50');
    await round.bet('10');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

    expect(await round.paying('50', () => round.refund('50'))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '50.00', bonus: '0.00' });
    expect(await round.paying('10', () => round.refund('10'))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '60.00', bonus: '0.00' });
    expect(await round.paying('10', () => round.refund('10'))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '60.00', bonus: '10.00' });
  });

  it('matches every refund that names no stake to a stake of its own', async () => {
    const round = await openRound('30');
    await round.bet('10');
    await round.bet('20');
    await round.grant();
    await round.bet('10');

    expect(await round.paying('10', () => round.refund('10'))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '10.00', bonus: '0.00' });
    expect(await round.paying('10', () => round.refund('10'))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '10.00', bonus: '10.00' });

    await round.paying('20', () => round.win('20'));
    expect(await round.funds()).toEqual({ cash: '30.00', bonus: '10.00' });
  });

  it('matches refunds that name no stake to stakes of their own once the grant is closed', async () => {
    const round = await openRound('20');
    const first = await round.grant();
    await round.bet('25');
    await round.bet('5');
    await round.grant();
    await round.bet('5');
    await lifecycle.forfeit({ grantId: first.grantId, reason: 'admin', note: 'Staff forfeit' });
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '5.00' });

    await round.paying('5', () => round.refund('5'));
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '5.00' });
    expect(await round.forfeited()).toBe('5.00');
    await round.paying('5', () => round.refund('5'));

    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '10.00' });
    expect(await round.forfeited()).toBe('5.00');
  });

  it('keeps a stake open for a refund that names none when a named refund took its twin', async () => {
    const round = await openRound('40');
    const own = await round.bet('10');
    await round.bet('10');
    await round.bet('20');
    await round.grant();
    await round.bet('10');

    await round.paying('10', () => round.refund('10'));
    await round.paying('10', () => round.refund('10', own.id));
    expect(await round.funds()).toEqual({ cash: '20.00', bonus: '0.00' });
    await round.paying('10', () => round.refund('10'));

    expect(await round.funds()).toEqual({ cash: '20.00', bonus: '10.00' });
  });

  it('keeps a stake open when the refund before it had no stake of that amount to take', async () => {
    const round = await openRound('20');
    await round.bet('20');
    await round.paying('10', () => round.refund('10'));
    await round.bet('10');
    await round.grant();
    await round.bet('10');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

    await round.paying('10', () => round.refund('10'));
    expect(await round.funds()).toEqual({ cash: '10.00', bonus: '0.00' });
    await round.paying('20', () => round.win('20'));
    expect(await round.funds()).toEqual({ cash: '20.00', bonus: '10.00' });
  });

  it.each([
    ['forfeited', 'before'],
    ['completed', 'before'],
    ['forfeited', 'while'],
    ['completed', 'while'],
  ])(
    'matches a refund to the next stake when an older one on a grant %s %s it ran left its entries incomplete',
    async (status, closed) => {
      const round = await openRound('10');
      const first = await round.grant();
      await round.bet('5');
      await round.bet('10');
      await round.bet('5');
      const close = async () => {
        await (status === 'completed'
          ? harness.api.closeRound(round.base)
          : lifecycle.forfeit({ grantId: first.grantId, reason: 'admin', note: 'Staff forfeit' }));
      };
      if (closed === 'before') {
        await close();
      }
      await round.refund('10', undefined, closed === 'while' ? close : undefined);
      expect((await first.row()).status).toBe(status);
      await dropLedgerReferences(first.grantId, { keepReversals: false });
      await dropClosedReturns(first.grantId);
      await round.drainCash(status === 'completed' ? '10' : '5');
      await round.grant();
      await round.bet('10');
      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

      await round.paying('10', () => round.refund('10'));

      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '10.00' });
    },
  );

  it.each([
    'before the refunds',
    'before refunds that name no ledger row',
    'between the refunds',
    'after an older refund',
  ])('keeps a cash stake open for its refund when an older grant closed %s', async (closed) => {
    const round = await openRound('40');
    const own = await round.bet('10');
    await round.bet('20');
    const grant = await round.grant(undefined, undefined, '4');
    await round.bet('10');
    await round.bet('10');
    await round.topUp('10');
    await round.bet('10');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });
    const forfeit = () =>
      lifecycle.forfeit({ grantId: grant.grantId, reason: 'admin', note: 'Staff forfeit' });
    await dropLedgerReferences(grant.grantId, { keepReversals: true });

    const closedFirst = closed.startsWith('before');
    if (closedFirst) {
      await forfeit();
    }
    await round.refund('10');
    await round.refund('10', own.id);
    expect(await round.funds()).toEqual({ cash: '20.00', bonus: '0.00' });
    if (closed === 'after an older refund' || closed === 'before refunds that name no ledger row') {
      await dropLedgerReferences(grant.grantId, { keepReversals: true });
    }
    if (!closedFirst) {
      await forfeit();
    }

    await round.paying('10', () => round.refund('10'));

    expect(await round.funds()).toEqual({ cash: '30.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('0.00');
  });

  it.each(['0', '20'])(
    'gives an older refund no stake that smaller refunds had used up, with %s of own cash staked',
    async (ownCash) => {
      const round = await openRound(moneyAdd('10', ownCash));
      if (ownCash !== '0') {
        await round.bet(ownCash);
      }
      const spent = await round.grant(undefined, undefined, '4');
      const { id } = await round.bet('10');
      await round.refund('5', id);
      await dropNamedBet(id);
      await round.refund('5', id);
      await dropNamedBet(id);
      const next = await round.grant(undefined, undefined, '4');
      await db.drizzle.db
        .update(promoGrant)
        .set({ expiresAt: sql`now() + interval '1 day'` })
        .where(eq(promoGrant.id, next.grantId));
      await round.bet('10');
      await lifecycle.forfeit({ grantId: next.grantId, reason: 'admin', note: 'Staff forfeit' });
      await dropLedgerReferences(spent.grantId, { keepReversals: true });
      await round.refund('10');
      await dropLedgerReferences(next.grantId, { keepReversals: false });
      await dropZeroReversals(spent.grantId);
      await lifecycle.forfeit({ grantId: spent.grantId, reason: 'admin', note: 'Staff forfeit' });
      expect(await round.funds()).toEqual({ cash: '10.00', bonus: '0.00' });
      await round.drainCash('10');
      await round.grant();
      await round.bet('10');
      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

      await round.paying('10', () => round.refund('10'));

      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '10.00' });
    },
  );

  it('gives no refund to a stake that smaller refunds had used up before more cash was staked', async () => {
    const round = await openRound('10');
    await round.bet('10');
    await round.refund('5');
    await round.refund('5');
    await round.topUp('10');
    await round.bet('20');
    await round.grant();
    await round.bet('10');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

    await round.paying('10', () => round.refund('10'));
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '10.00' });
    await round.paying('20', () => round.refund('20'));

    expect(await round.funds()).toEqual({ cash: '20.00', bonus: '10.00' });
  });

  it.each(['0', '20'])(
    'leaves a live grant its refund when older stakes are used up and %s of own cash is staked',
    async (ownCash) => {
      const round = await openRound(moneyAdd('10', ownCash));
      await round.bet('10');
      await round.refund('5');
      await round.refund('5');
      if (ownCash !== '0') {
        await round.bet(ownCash);
      }
      const older = await round.grant(undefined, undefined, '4');
      await round.bet('10');
      await lifecycle.forfeit({ grantId: older.grantId, reason: 'admin', note: 'Staff forfeit' });
      await round.refund('10');
      await dropLedgerReferences(older.grantId, { keepReversals: false });
      await round.drainCash('10');
      await round.grant();
      await round.bet('10');
      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

      await round.paying('10', () => round.refund('10'));

      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '10.00' });
    },
  );

  it.each(['refund', 'win'] as const)(
    'gives a %s that matches no stake to the live grant when an older refund left no entry',
    async (kind) => {
      const round = await openRound('10');
      const older = await round.grant(undefined, undefined, '4');
      await round.bet('10');
      await lifecycle.forfeit({ grantId: older.grantId, reason: 'admin', note: 'Staff forfeit' });
      await round.refund('10');
      await dropLedgerReferences(older.grantId, { keepReversals: false });
      await round.drainCash('10');
      await round.grant();
      await round.bet('10');

      await round.paying<unknown>('5', () => (kind === 'win' ? round.win('5') : round.refund('5')));

      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '5.00' });
    },
  );

  it('returns named own cash in full when older forfeits exceed the stake of their grant', async () => {
    const round = await openRound('6');
    const own = await round.bet('6');
    const older = await round.grant();
    const first = await round.bet('6');
    await lifecycle.forfeit({ grantId: older.grantId, reason: 'admin', note: 'Staff forfeit' });
    const live = await round.grant();
    const second = await round.bet('6');
    await round.refund('6', first.id);
    await round.refund('6', second.id);
    await dropLedgerReferences(older.grantId, { keepReversals: false });
    await dropLedgerReferences(live.grantId, { keepReversals: true });
    await setReturned(older.grantId, 'forfeit', '7');
    await setReturned(live.grantId, 'reversal', '5');
    const { bonus } = await round.funds();

    await round.refund('6', own.id);

    expect(await round.funds()).toEqual({ cash: '6.00', bonus });
  });

  it.each([
    ['win', '12', '6.00', '9.00'],
    ['refund', '6', '3.00', '6.00'],
  ] as const)(
    'splits a %s by the funds left when an older partial refund recorded only its bonus part',
    async (kind, amount, cash, forfeited) => {
      const round = await openRound('6');
      const grant = await round.grant();
      await round.bet('12');
      await lifecycle.forfeit({ grantId: grant.grantId, reason: 'admin', note: 'Staff forfeit' });
      await round.refund('6');
      expect(await round.forfeited()).toBe('3.00');
      await dropLedgerReferences(grant.grantId, { keepReversals: false });
      await round.drainCash('3');

      await round.paying<unknown>(amount, () =>
        kind === 'win' ? round.win(amount) : round.refund(amount),
      );

      expect(await round.funds()).toEqual({ cash, bonus: '0.00' });
      expect(await round.forfeited()).toBe(forfeited);
    },
  );

  it('keeps a partly refunded cash stake used up after the grant beside it closes', async () => {
    const round = await openRound('10');
    await round.bet('10');
    const older = await round.grant();
    await round.bet('10');
    await dropLedgerReferences(older.grantId, { keepReversals: true });
    await round.refund('4');
    expect(await round.funds()).toEqual({ cash: '2.00', bonus: '2.00' });
    await lifecycle.forfeit({ grantId: older.grantId, reason: 'admin', note: 'Staff forfeit' });
    await round.drainCash('2');
    await round.grant();
    await round.bet('10');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

    await round.paying('10', () => round.refund('10'));

    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '10.00' });
  });

  describe('after older refunds returned more on a closed grant than it staked', () => {
    const olderRound = async (ownCash: string) => {
      const round = await openRound(moneyAdd('6', ownCash));
      const older = await round.grant();
      const first = await round.bet('6');
      await lifecycle.forfeit({ grantId: older.grantId, reason: 'admin', note: 'Staff forfeit' });
      const own = ownCash === '0' ? null : await round.bet(ownCash);
      const live = await round.grant(undefined, undefined, '1000');
      const second = await round.bet('6');
      await round.refund('6', first.id);
      await round.refund('6', second.id);
      await dropLedgerReferences(older.grantId, { keepReversals: false });
      await dropLedgerReferences(live.grantId, { keepReversals: true });
      await setReturned(live.grantId, 'reversal', '2');
      await addOlderReversal(live.grantId, first.id, '3');
      await round.drainCash('6');
      return { round, own, live };
    };

    it.each(['win', 'refund'] as const)(
      'gives a %s on cash staked later to that cash alone',
      async (kind) => {
        const { round } = await olderRound('0');
        const { bonus } = await round.funds();
        await round.topUp('1');
        const { id } = await round.bet('1');

        await round.paying<unknown>('1', () =>
          kind === 'win' ? round.win('1') : round.refund('1', id),
        );

        expect(await round.funds()).toEqual({ cash: '1.00', bonus });
      },
    );

    it('splits a win with nothing outstanding by the funds first staked', async () => {
      const { round } = await olderRound('0');
      const before = await round.funds();

      await round.paying('12', () => round.win('12'));

      expect(await round.funds()).toEqual({
        cash: '6.00',
        bonus: cents(moneyAdd(before.bonus, '6')),
      });
    });

    it('returns own cash that no refund had named', async () => {
      const { round, own } = await olderRound('10');
      const { bonus } = await round.funds();

      await round.paying('10', () => round.refund('10', own?.id));

      expect(await round.funds()).toEqual({ cash: '10.00', bonus });
    });

    it.each([
      ['pending', 'refund'],
      ['pending', 'win'],
      ['credited', 'refund'],
      ['credited', 'win'],
    ] as const)(
      'takes back the %s progress of a refunded stake on the next %s',
      async (kind, next) => {
        const { round, own, live } = await olderRound('10');
        await setProgress(live.grantId, kind, '1');

        await round.paying<unknown>('10', () =>
          next === 'win' ? round.win('10', { isFinal: true }) : round.refund('10', own?.id),
        );

        const { wageringProgress } = await live.row();
        expect(cents(wageringProgress)).toBe('0.00');
        const deltas = (await live.entries()).map(({ wageringDelta }) => wageringDelta);
        expect(cents(deltas.reduce(moneyAdd))).toBe('0.00');
      },
    );

    it('keeps the progress of a stake placed after the older refunds', async () => {
      const { round, live } = await olderRound('0');
      await setProgress(live.grantId, 'pending', '1');
      await round.topUp('2');
      await round.bet('2');

      await round.win('1', { isFinal: true });

      expect(cents((await live.row()).wageringProgress)).toBe('2.00');
    });
  });

  it('counts older refunds that ran in one transaction together', async () => {
    const round = await openRound('6');
    const grant = await round.grant();
    await round.bet('6');
    const first = await round.bet('3');
    const second = await round.bet('3');
    await lifecycle.forfeit({ grantId: grant.grantId, reason: 'admin', note: 'Staff forfeit' });
    await round.refundTogether('3', [first.id, second.id]);
    await setReturned(grant.grantId, 'forfeit', '1.5');
    await dropLedgerReferences(grant.grantId, { keepReversals: false });
    const before = await round.forfeited();

    await round.paying('12', () => round.win('12'));

    expect(await round.funds()).toMatchObject({ cash: '6.00' });
    expect(moneySubtract(await round.forfeited(), before)).toBe(moneySubtract('6', '0'));
  });

  it('splits a partial refund by the funds of the stake when the caller gives no round totals', async () => {
    const round = await openRound('5');
    await round.grant();
    await round.bet('10');

    const { bonusShare, realShare } = await db.drizzle.db.transaction((tx) =>
      harness.wagering.settle(tx, {
        ...round.base,
        amount: '4',
        kind: 'bet_reversal',
        realBalance: '0',
      }),
    );

    expect([cents(bonusShare), cents(realShare)]).toEqual(['2.00', '2.00']);
  });

  it('splits a refund that matches no stake over everything outstanding in the round', async () => {
    const round = await openRound('90');
    await round.bet('90');
    await round.grant();
    await round.bet('10');

    expect(await round.paying('20', () => round.refund('20'))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '18.00', bonus: '2.00' });
    expect(await round.paying('80', () => round.refund('80'))).toMatchObject(paid);
    expect(await round.funds()).toEqual({ cash: '90.00', bonus: '10.00' });
  });

  it('moves nothing when a rollback or a win is replayed', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    await round.grant();
    await round.bet('10');
    const winRef = randomUUID();
    const rollbackRef = randomUUID();
    await round.paying('110', () => round.win('110', { providerRefId: winRef }));
    await round.rollback(own.ref, '100', rollbackRef);
    const settled = await round.funds();
    expect(settled).toEqual({ cash: '200.00', bonus: '10.00' });

    await round.paying('0', () => round.win('110', { providerRefId: winRef }));
    await round.rollback(own.ref, '0', rollbackRef);

    expect(await round.funds()).toEqual(settled);
    expect(await round.moves()).toHaveLength(4);
  });

  it('forfeits only the bonus part once the grant is forfeited', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    const grant = await round.grant();
    const bonus = await round.bet('10');
    await lifecycle.forfeit({ grantId: grant.grantId, reason: 'admin', note: 'Staff forfeit' });

    await round.paying('110', () => round.win('110'));
    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('10.00');

    await round.rollback(bonus.ref, '10');
    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('20.00');

    await round.paying('50', () => round.win('50'));
    expect(await round.funds()).toEqual({ cash: '150.00', bonus: '0.00' });

    await round.rollback(own.ref, '100');
    expect(await round.funds()).toEqual({ cash: '250.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('20.00');
  });

  it('pays everything as cash once the grant is completed', async () => {
    const round = await openRound('130');
    const own = await round.bet('100');
    const grant = await round.grant();
    const mixed = await round.bet('35');
    await harness.api.closeRound(round.base);
    expect((await grant.row()).status).toBe('completed');
    expect(await round.funds()).toEqual({ cash: '5.00', bonus: '0.00' });

    await round.paying('135', () => round.win('135'));
    expect(await round.funds()).toEqual({ cash: '140.00', bonus: '0.00' });
    await round.rollback(mixed.ref, '35');
    await round.paying('50', () => round.win('50'));
    await round.rollback(own.ref, '100');
    expect(await round.funds()).toEqual({ cash: '325.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('0.00');
    expect(cents((await grant.row()).bonusBalance)).toBe('0.00');
  });

  it('returns own cash in full after a refund on a forfeited grant that left only a forfeit entry', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    const grant = await round.grant();
    const bonus = await round.bet('10');
    await lifecycle.forfeit({ grantId: grant.grantId, reason: 'admin', note: 'Staff forfeit' });
    await round.rollback(bonus.ref, '10');
    await dropLedgerReferences(grant.grantId, { keepReversals: false });

    await round.rollback(own.ref, '100');

    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('10.00');
  });

  it.each(['named', 'unnamed'])(
    'returns own cash for a %s refund when an older refund on a completed grant left no entry',
    async (reference) => {
      const round = await openRound('110');
      const own = await round.bet('100');
      const first = await round.grant();
      const mixed = await round.bet('20');
      await harness.api.closeRound(round.base);
      expect((await first.row()).status).toBe('completed');
      await round.rollback(mixed.ref, '20');
      await dropLedgerReferences(first.grantId, { keepReversals: false });
      await dropClosedReturns(first.grantId);
      const second = await round.grant();
      await round.drainCash('20');
      const bonus = await round.bet('10');
      await dropLedgerReferences(second.grantId, { keepReversals: true });
      await lifecycle.forfeit({ grantId: second.grantId, reason: 'admin', note: 'Staff forfeit' });
      expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

      await round.refund('100', reference === 'named' ? own.id : undefined);
      expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
      await round.rollback(bonus.ref, '10');
      expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
      expect(await round.forfeited()).toBe('10.00');
    },
  );

  it('returns own cash when an older refund of a mixed stake recorded only its bonus part', async () => {
    const round = await openRound('105');
    const own = await round.bet('100');
    const first = await round.grant();
    const mixed = await round.bet('15');
    await lifecycle.forfeit({ grantId: first.grantId, reason: 'admin', note: 'Staff forfeit' });
    await round.rollback(mixed.ref, '15');
    await dropLedgerReferences(first.grantId, { keepReversals: false });
    await round.drainCash('5');
    const second = await round.grant();
    await round.bet('10');
    await lifecycle.forfeit({ grantId: second.grantId, reason: 'admin', note: 'Staff forfeit' });

    await round.rollback(own.ref, '100');

    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('10.00');
  });

  it('keeps a stake refunded on a closed grant in the max-bet total of the round', async () => {
    const round = await openRound('0');
    const first = await round.grant();
    const refunded = await round.bet('10');
    await lifecycle.forfeit({ grantId: first.grantId, reason: 'admin', note: 'Staff forfeit' });
    await round.rollback(refunded.ref, '10');
    await round.grant(undefined, '12');

    expect(
      await harness.api.bet({ ...round.base, amount: '3', providerRefId: randomUUID() }),
    ).toMatchObject({ status: 'refused' });
    await round.bet('2');
  });

  it.each([
    ['bonus', '0'],
    ['cash', '10'],
  ])(
    'keeps a %s stake in the max-bet total when its refund began before the grant closed and ran after',
    async (_funds, cash) => {
      const round = await openRound(cash);
      const first = await round.grant();
      const refunded = await round.bet('10');
      await round.refund('10', refunded.id, async () => {
        await lifecycle.forfeit({ grantId: first.grantId, reason: 'admin', note: 'Staff forfeit' });
      });
      await round.grant(undefined, '12');

      expect(
        await harness.api.bet({ ...round.base, amount: '3', providerRefId: randomUUID() }),
      ).toMatchObject({ status: 'refused' });
      await round.bet('2');
    },
  );

  it('keeps a stake refunded on a closed grant in the max-bet total when its entries name no ledger row', async () => {
    const round = await openRound('10');
    const first = await round.grant();
    const refunded = await round.bet('10');
    await lifecycle.forfeit({ grantId: first.grantId, reason: 'admin', note: 'Staff forfeit' });
    await round.rollback(refunded.ref, '10');
    await dropLedgerReferences(first.grantId, { keepReversals: true });
    await round.grant(undefined, '12');

    expect(
      await harness.api.bet({ ...round.base, amount: '3', providerRefId: randomUUID() }),
    ).toMatchObject({ status: 'refused' });
  });

  it('drops a stake refunded on a live grant when the close that followed had begun earlier', async () => {
    const round = await openRound('0');
    const first = await round.grant();
    const refunded = await round.bet('10');
    await round.rollback(refunded.ref, '10');
    await lifecycle.forfeit({ grantId: first.grantId, reason: 'admin', note: 'Staff forfeit' });
    await db.drizzle.db
      .update(promoGrant)
      .set({ closedAt: sql`${promoGrant.closedAt} - interval '1 hour'` })
      .where(eq(promoGrant.id, first.grantId));
    await round.grant(undefined, '12');

    await round.bet('10');
  });

  it('drops a stake refunded on a live grant from the max-bet total of the round', async () => {
    const round = await openRound('0');
    await round.grant(undefined, '12');
    const refunded = await round.bet('10');
    await round.rollback(refunded.ref, '10');

    await round.bet('10');
  });

  it('keeps a bonus stake outstanding when an earlier forfeit entry came from a win', async () => {
    const round = await openRound('100');
    await round.bet('100');
    const grant = await round.grant();
    const bonus = await round.bet('10');
    await lifecycle.forfeit({ grantId: grant.grantId, reason: 'admin', note: 'Staff forfeit' });
    await round.paying('110', () => round.win('110'));
    await dropLedgerReferences(grant.grantId, { keepReversals: false });

    await round.rollback(bonus.ref, '10');

    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('20.00');
  });

  it('forfeits only the bonus part once the grant is expired', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    const grant = await round.grant();
    const bonus = await round.bet('10');
    await db.drizzle.db
      .update(promoGrant)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(promoGrant.id, grant.grantId));
    await lifecycle.expireDue();
    expect((await grant.row()).status).toBe('expired');

    await round.paying('110', () => round.win('110'));
    await round.rollback(bonus.ref, '10');
    await round.rollback(own.ref, '100');

    expect(await round.funds()).toEqual({ cash: '200.00', bonus: '0.00' });
    expect(await round.forfeited()).toBe('20.00');
  });

  it('settles own cash and two grants in one round', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    const first = await round.grant();
    const firstBonus = await round.bet('10');
    const second = await round.grant();
    await round.bet('10');

    await round.paying('120', () => round.win('120'));
    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '20.00' });
    await round.rollback(firstBonus.ref, '10');
    expect(cents((await first.row()).bonusBalance)).toBe('20.00');
    expect(cents((await second.row()).bonusBalance)).toBe('10.00');
    await round.rollback(own.ref, '100');
    expect(await round.funds()).toEqual({ cash: '200.00', bonus: '30.00' });
  });

  it('counts a refund taken back by a correction as own cash staked again', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    await round.grant();
    await round.bet('10');
    await round.rollback(own.ref, '100');
    const restake = await round.takeBackRefund('100');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '0.00' });

    await round.paying('110', () => round.win('110'));
    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '10.00' });
    await round.paying('100', () => round.refund('100', restake));
    expect(await round.funds()).toEqual({ cash: '200.00', bonus: '10.00' });
  });

  it('settles a round whose stakes were recorded before entries named their ledger row', async () => {
    const round = await openRound('100');
    const own = await round.bet('100');
    const grant = await round.grant();
    const bonus = await round.bet('10');
    await dropLedgerReferences(grant.grantId, { keepReversals: true });

    await round.rollback(bonus.ref, '10');
    expect(await round.funds()).toEqual({ cash: '0.00', bonus: '10.00' });
    await round.rollback(own.ref, '100');
    expect(await round.funds()).toEqual({ cash: '100.00', bonus: '10.00' });
  });
});

describe('a round holding one stake', () => {
  it('splits a win and a partial refund by the funds of the stake', async () => {
    const round = await openRound('5');
    const grant = await round.grant();
    const mixed = await round.bet('10');

    await round.paying('20', () => round.win('20'));
    expect(await round.funds()).toEqual({ cash: '10.00', bonus: '15.00' });
    await round.paying('4', () => round.refund('4'));
    expect(await round.funds()).toEqual({ cash: '12.00', bonus: '17.00' });
    await round.paying('6', () => round.refund('6', mixed.id));
    expect(await round.funds()).toEqual({ cash: '15.00', bonus: '20.00' });
    expect(cents((await grant.row()).wageringProgress)).toBe('0.00');
  });
});
