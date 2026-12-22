import { creditDepositByAddress } from '../service/deposit-address/credit-deposit-by-address.js';
import { getTransactions } from '../service/history/get-transactions.js';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_PAYMENT_PROVIDER,
  WALLET_FEE_ALREADY_REFUNDED,
  WALLET_FEE_REFUND_UNMATCHED,
  WalletCorrectionTypeError,
  type WalletCreditArgs,
  type WalletDebitArgs,
} from '@openora/core/contracts';
import { auditLog } from '@openora/core/audit/schema';
import { drainAuditOutbox } from '@openora/core/audit/server';
import { findOneOrThrow, moneyAdd, moneyCompare } from '@openora/core/server';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import { promoGrant, promoWeight, promoWeightProfile } from '@openora/core/promo/schema/bonus';
import { createCasinoLedger, seedCasinoRound } from '../../testing/casino-ledger-harness.js';
import { balanceOf, ledgerOf, seedWallet, walletWorld } from '../../testing/wallet-flow-harness.js';
import { ledgerPlayEligibility, walletDepositAddress, walletTurnover } from '../schema/index.js';

let db: TestDb;
let redis: TestRedis;
let harness: ReturnType<typeof createCasinoLedger>;

beforeAll(async () => {
  [db, redis] = await Promise.all([createTestDb(), createTestRedis()]);
  harness = createCasinoLedger(db);
});

afterAll(async () => {
  await Promise.all([db?.drop(), redis?.quit()]);
});

type Round = Awaited<ReturnType<typeof seedCasinoRound>>['base'];

const refOf = (round: Round, providerRefId: string = randomUUID()) => ({
  providerName: round.providerName,
  providerRefId,
  externalRoundId: round.externalRoundId,
});

const feeOf = (round: Round, amount: string, providerRefId?: string): WalletDebitArgs => ({
  userId: round.userId,
  amount,
  currency: 'USD',
  type: 'fee',
  providerRef: refOf(round, providerRefId),
});

const refundOf = (
  round: Round,
  amount: string,
  reversesTransactionId: string | undefined,
  providerRefId?: string,
): WalletCreditArgs => ({
  userId: round.userId,
  amount,
  currency: 'USD',
  type: 'fee_refund',
  providerRef: refOf(round, providerRefId),
  reversesTransactionId,
});

const debit = (args: WalletDebitArgs) =>
  db.drizzle.db.transaction((tx) => harness.commands.debit(tx, args));

const credit = (args: WalletCreditArgs) =>
  db.drizzle.db.transaction((tx) => harness.commands.credit(tx, args));

async function chargedFee(round: Round, amount: string, providerRefId?: string) {
  const charged = await debit(feeOf(round, amount, providerRefId));
  if (!charged.ok || !charged.moved) {
    throw new Error('fee did not move');
  }
  return charged.transactionId;
}

const isMoney = (actual: string | undefined, expected: string) =>
  actual !== undefined && moneyCompare(actual, expected) === 0;

async function grantFor(userId: string) {
  const { db: pg } = db.drizzle;
  const profile = findOneOrThrow(
    await pg.insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
    new Error('Missing seeded weight profile'),
  );
  await pg.insert(promoWeight).values({
    profileId: profile.id,
    scope: 'product',
    scopeRef: 'casino',
    contributionPercent: '100',
  });
  const granted = await pg.transaction((tx) =>
    harness.grants.grant(tx, {
      userId,
      currency: 'USD',
      amount: '10',
      source: 'deposit',
      sourceRef: randomUUID(),
      actor: { type: 'system' },
      terms: {
        wageringMultiplier: '2',
        expiryDays: 30,
        weightProfileId: profile.id,
        excludedProducts: [],
      },
    }),
  );
  if (!granted.ok) {
    throw new Error('Grant refused: ' + granted.reason);
  }
  return async () =>
    findOneOrThrow(
      await pg.select().from(promoGrant).where(eq(promoGrant.id, granted.grantId)),
      new Error('Missing grant row'),
    );
}

describe('table fees', () => {
  it('charges a fee and refunds it once each when both are replayed', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '100');
    const ref = randomUUID();
    const charges = [await debit(feeOf(base, '2.5', ref)), await debit(feeOf(base, '2.5', ref))];
    const [charged] = charges;
    if (!charged?.ok || !charged.moved) {
      throw new Error('fee did not move');
    }
    expect(charges[1]).toMatchObject({
      ok: true,
      moved: false,
      replayedTransactionId: charged.transactionId,
    });
    expect(isMoney(await balance(), '97.5')).toBe(true);

    const refundRef = randomUUID();
    const refunds = await Promise.all([
      credit(refundOf(base, '2.5', charged.transactionId, refundRef)),
      credit(refundOf(base, '2.5', charged.transactionId, refundRef)),
    ]);
    expect(refunds.filter((result) => result.ok && result.moved)).toHaveLength(1);
    expect(refunds.every((result) => result.ok)).toBe(true);
    expect(isMoney(await balance(), '100')).toBe(true);
    expect(
      (await moves()).map(({ type, direction, reversedTransactionId }) => ({
        type,
        direction,
        reversedTransactionId,
      })),
    ).toEqual(
      expect.arrayContaining([
        { type: 'fee', direction: 'debit', reversedTransactionId: null },
        {
          type: 'fee_refund',
          direction: 'credit',
          reversedTransactionId: charged.transactionId,
        },
      ]),
    );
    expect(await moves()).toHaveLength(2);
  });

  it('refuses a second refund, a refund that matches no fee and a reused refund ref', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '100');
    const [first, second] = [await chargedFee(base, '2'), await chargedFee(base, '2')];
    const stake = await debit({ ...feeOf(base, '1'), type: 'bet' });
    if (!stake.ok || !stake.moved) {
      throw new Error('stake did not move');
    }
    const refundRef = randomUUID();
    expect(await credit(refundOf(base, '2', first, refundRef))).toMatchObject({
      ok: true,
      moved: true,
    });
    expect(await credit(refundOf(base, '2', first))).toEqual({
      ok: false,
      reason: WALLET_FEE_ALREADY_REFUNDED,
    });
    for (const unmatched of [
      refundOf(base, '1', undefined),
      refundOf(base, '1', 'not-a-fee'),
      refundOf(base, '1', randomUUID()),
      refundOf(base, '1', stake.transactionId),
      refundOf(base, '2.5', second),
      { ...refundOf(base, '1', second), providerRef: { ...refOf(base), providerName: 'other' } },
      {
        ...refundOf(base, '1', second),
        providerRef: { ...refOf(base), externalRoundId: randomUUID() },
      },
    ]) {
      expect(await credit(unmatched)).toEqual({ ok: false, reason: WALLET_FEE_REFUND_UNMATCHED });
    }
    await expect(credit(refundOf(base, '2', second, refundRef))).rejects.toMatchObject({
      name: 'WalletReplayMismatchError',
    });
    expect(isMoney(await balance(), '97')).toBe(true);
    expect((await moves()).map(({ type }) => type).sort()).toEqual([
      'bet',
      'fee',
      'fee',
      'fee_refund',
    ]);
  });

  it('pays one of two concurrent refunds of the same fee', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '100');
    const fee = await chargedFee(base, '3');
    const outcomes = await Promise.all([
      credit(refundOf(base, '3', fee)),
      credit(refundOf(base, '3', fee)),
    ]);
    expect(outcomes.filter((outcome) => outcome.ok && outcome.moved)).toHaveLength(1);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([
      { ok: false, reason: WALLET_FEE_ALREADY_REFUNDED },
    ]);
    expect(isMoney(await balance(), '100')).toBe(true);
    expect((await moves()).map(({ type }) => type).sort()).toEqual(['fee', 'fee_refund']);
  });

  it('refuses a fee the real balance cannot cover and a fee without a stable ref', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '1');
    const refused = await debit(feeOf(base, '2'));
    expect(refused.ok).toBe(false);
    expect(isMoney(refused.ok ? undefined : refused.available, '1')).toBe(true);
    await expect(
      debit({ ...feeOf(base, '1'), providerRef: { ...refOf(base), providerRefId: '' } }),
    ).rejects.toMatchObject({ name: 'WalletFeeRefRequiredError' });
    const fee = await chargedFee(base, '1');
    await expect(
      credit({ ...refundOf(base, '1', fee), providerRef: undefined }),
    ).rejects.toMatchObject({ name: 'WalletFeeRefRequiredError' });
    expect(isMoney(await balance(), '0')).toBe(true);
    expect((await moves()).map(({ type }) => type)).toEqual(['fee']);
  });

  it('refuses a fee credited or a refund debited', async () => {
    const { base, moves } = await seedCasinoRound(db, '10');
    await expect(debit({ ...feeOf(base, '1'), type: 'fee_refund' })).rejects.toBeInstanceOf(
      WalletCorrectionTypeError,
    );
    await expect(
      credit({ ...refundOf(base, '1', randomUUID()), type: 'fee' }),
    ).rejects.toBeInstanceOf(WalletCorrectionTypeError);
    expect(await moves()).toEqual([]);
  });

  it('refuses a fee from a player barred from play, replays a retry and still refunds', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '10');
    const feeRef = randomUUID();
    const fee = await chargedFee(base, '1', feeRef);
    await db.drizzle.db
      .update(ledgerPlayEligibility)
      .set({ rgBlocked: true, version: 2 })
      .where(eq(ledgerPlayEligibility.userId, base.userId));
    await expect(debit(feeOf(base, '1'))).rejects.toMatchObject({
      name: 'WalletRgRestrictedError',
    });
    expect(await debit(feeOf(base, '1', feeRef))).toMatchObject({
      ok: true,
      moved: false,
      replayedTransactionId: fee,
    });
    expect(await credit(refundOf(base, '1', fee))).toMatchObject({ ok: true, moved: true });
    expect(isMoney(await balance(), '10')).toBe(true);
    expect((await moves()).map(({ type }) => type).sort()).toEqual(['fee', 'fee_refund']);
  });

  it('keeps a fee and its refund out of bonus wagering, wager and loss spend and GGR', async () => {
    const { base, balance } = await seedCasinoRound(db, '100');
    const { db: pg } = db.drizzle;
    const grant = await grantFor(base.userId);
    const since = new Date(Date.now() - 60_000);
    const snapshot = async () => {
      const { wageringProgress, bonusBalance } = await grant();
      const summary = await harness.reporting.summary({ currency: 'USD' });
      const spend = (type: 'wager' | 'loss') =>
        harness.rgLedger.spendFor(pg, base.userId, type, 'daily', since, 'USD');
      return {
        progress: wageringProgress,
        bonusBalance,
        ggr: summary.ggr.find(({ currency }) => currency === 'USD')?.total ?? '0',
        ngr: summary.ngr.find(({ currency }) => currency === 'USD')?.total ?? '0',
        wager: await spend('wager'),
        loss: await spend('loss'),
        fees: summary.fees.find(({ currency }) => currency === 'USD')?.total ?? '0',
      };
    };
    const playOf = async () => {
      const { fees, ...play } = await snapshot();
      return { fees, play };
    };

    const before = await playOf();
    const fee = await chargedFee(base, '3');
    expect(isMoney(await balance(), '97')).toBe(true);
    const charged = await playOf();
    expect(charged.play).toEqual(before.play);
    expect(moneyCompare(charged.fees, moneyAdd(before.fees, '3'))).toBe(0);
    expect(await credit(refundOf(base, '3', fee))).toMatchObject({ ok: true, moved: true });
    expect(isMoney(await balance(), '100')).toBe(true);
    const refunded = await playOf();
    expect(refunded.play).toEqual(before.play);
    expect(moneyCompare(refunded.fees, before.fees)).toBe(0);

    expect(
      await harness.api.bet({ ...base, amount: '5', providerRefId: randomUUID() }),
    ).toMatchObject({ status: 'applied' });
    await harness.api.closeRound(base);
    const afterBet = await snapshot();
    expect(moneyCompare(afterBet.progress, before.play.progress)).toBeGreaterThan(0);
    expect(isMoney(afterBet.wager, '5')).toBe(true);
    expect(isMoney(afterBet.loss, '5')).toBe(true);
    expect(moneyCompare(afterBet.ggr, before.play.ggr)).toBeGreaterThan(0);
    expect(moneyCompare(afterBet.ngr, before.play.ngr)).toBeGreaterThan(0);
  });

  it('takes a fee from real money only and leaves a live bonus untouched', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '1');
    const grant = await grantFor(base.userId);
    const refused = await debit(feeOf(base, '2'));
    expect(refused.ok).toBe(false);
    expect(isMoney(refused.ok ? undefined : refused.available, '1')).toBe(true);
    expect(isMoney((await grant()).bonusBalance, '10')).toBe(true);
    expect(isMoney(await balance(), '1')).toBe(true);
    expect(await moves()).toEqual([]);
  });

  it('charges a fee a live bonus lock would refuse as an outflow', async () => {
    const { base, balance } = await seedCasinoRound(db, '10');
    await db.drizzle.db.insert(promoGrant).values({
      userId: base.userId,
      currency: 'USD',
      source: 'deposit',
      sourceRef: randomUUID(),
      terms: { wageringMultiplier: '2', expiryDays: 30, weights: [] },
      grantedAmount: '3',
      bonusBalance: '3',
      linkedCash: '10',
      wageringRequired: '6',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(
      debit({ userId: base.userId, amount: '1', currency: 'USD', type: 'gift' }),
    ).rejects.toMatchObject({ name: 'BonusFundsLockedError' });
    expect(await debit(feeOf(base, '2'))).toMatchObject({ ok: true, moved: true });
    expect(isMoney(await balance(), '8')).toBe(true);
  });
});

it('charges a fee while deposit turnover is unmet and adds no turnover progress', async () => {
  const { userId, walletId } = await seedWallet(db);
  const { commands, service } = walletWorld(db, redis, { turnover: true });
  const address = randomUUID();
  await db.drizzle.db.insert(walletDepositAddress).values({
    address,
    userId,
    currency: 'USD',
    providerName: DEFAULT_PAYMENT_PROVIDER,
  });
  await creditDepositByAddress(service, {
    kind: 'deposit',
    address,
    amount: '3',
    currency: 'USD',
    externalId: randomUUID(),
    txHash: randomUUID(),
  });
  const debitAs = (type: 'fee' | 'gift') =>
    db.drizzle.db.transaction((tx) =>
      commands.debit(tx, {
        userId,
        amount: '2',
        currency: 'USD',
        type,
        providerRef: { providerName: 'table', providerRefId: randomUUID() },
      }),
    );
  await expect(debitAs('gift')).rejects.toMatchObject({
    data: { reason: 'turnover_requirement_unmet' },
  });
  expect(await debitAs('fee')).toMatchObject({ ok: true, moved: true });
  const turnover = findOneOrThrow(
    await db.drizzle.db.select().from(walletTurnover).where(eq(walletTurnover.userId, userId)),
    new Error('Missing turnover row'),
  );
  expect(moneyCompare(turnover.progress, '0')).toBe(0);
  expect(moneyCompare(await balanceOf(db, walletId), '11')).toBe(0);

  const fees = await getTransactions(service, {
    userId,
    page: 1,
    limit: 10,
    types: ['fee', 'fee_refund'],
  });
  expect(fees.items.map(({ type }) => type)).toEqual(['fee']);
  expect((await ledgerOf(db, walletId)).map(({ type }) => type).sort()).toEqual([
    'deposit',
    'deposit',
    'fee',
  ]);
});

it('audits a fee at or above the significant amount threshold in the fee transaction', async () => {
  const { userId } = await seedWallet(db, { USD: '20' });
  const { commands } = walletWorld(db, redis, { significantAmountThresholds: { USD: '5' } });
  const charge = async (amount: string) => {
    const charged = await db.drizzle.db.transaction((tx) =>
      commands.debit(tx, {
        userId,
        amount,
        currency: 'USD',
        type: 'fee',
        providerRef: { providerName: 'table', providerRefId: randomUUID() },
      }),
    );
    if (!charged.ok || !charged.moved) {
      throw new Error('fee did not move');
    }
    return charged.transactionId;
  };
  const [small, large] = [await charge('4'), await charge('5')];
  await drainAuditOutbox(db.drizzle.db);
  const audited = await db.drizzle.db
    .select({ action: auditLog.action, resourceId: auditLog.resourceId, after: auditLog.after })
    .from(auditLog)
    .where(inArray(auditLog.resourceId, [small, large]));
  expect(audited).toEqual([
    {
      action: 'wallet.large_fee.recorded',
      resourceId: large,
      after: expect.objectContaining({ userId, currency: 'USD', threshold: '5' }),
    },
  ]);
});
