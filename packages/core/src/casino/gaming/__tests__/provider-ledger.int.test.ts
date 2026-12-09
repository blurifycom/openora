import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyEquals } from '@openora/core/server';
import { ledgerUserLimit } from '@openora/core/wallet/schema';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';

let db: TestDb;
let api: ReturnType<typeof createCasinoLedger>['api'];

beforeAll(async () => {
  db = await createTestDb();
  api = createCasinoLedger(db).api;
});

afterAll(async () => db?.drop());

describe('casino provider ledger', () => {
  it('replays bet, win and rollback without moving the balance again', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '100');
    const bet = { ...base, amount: '10', providerRefId: randomUUID() };
    const win = { ...base, amount: '15', providerRefId: randomUUID() };
    const reverse = { ...base, targetRefId: bet.providerRefId, providerRefId: randomUUID() };

    expect(await api.bet(bet)).toMatchObject({ status: 'applied' });
    expect(await api.bet(bet)).toMatchObject({ status: 'replayed' });
    expect(await api.win(win)).toMatchObject({ status: 'applied' });
    expect(await api.win(win)).toMatchObject({ status: 'replayed' });
    expect(await api.reverse(reverse)).toMatchObject({ status: 'applied' });
    expect(await api.reverse(reverse)).toMatchObject({ status: 'replayed' });
    expect(await moves()).toHaveLength(3);
    expect(moneyEquals((await balance()) ?? '0', '115')).toBe(true);
  });

  it('keeps the balance intact when a rollback arrives before the bet', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '100');
    const bet = { ...base, amount: '10', providerRefId: randomUUID() };
    const reverse = { ...base, targetRefId: bet.providerRefId, providerRefId: randomUUID() };

    expect(await api.reverse(reverse)).toMatchObject({
      status: 'refused',
      reason: 'bet_not_found',
    });
    expect(await api.bet(bet)).toMatchObject({ status: 'refused', reason: 'already_reversed' });
    expect(await moves()).toEqual([]);
    expect(moneyEquals((await balance()) ?? '0', '100')).toBe(true);
  });

  it('serializes two bets that together exceed the available balance', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '10');
    const replies = await Promise.all([
      api.bet({ ...base, amount: '8', providerRefId: randomUUID() }),
      api.bet({ ...base, amount: '8', providerRefId: randomUUID() }),
    ]);

    expect(replies.map(({ status }) => status).sort()).toEqual(['applied', 'refused']);
    expect(replies.find(({ status }) => status === 'refused')).toMatchObject({
      reason: 'insufficient_funds',
    });
    expect(await moves()).toHaveLength(1);
    expect(moneyEquals((await balance()) ?? '0', '2')).toBe(true);
  });

  it('denies a payout for a different account or currency than the open round', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '100');
    const other = await seedCasinoRound(db, '100');
    expect(await api.bet({ ...base, amount: '10', providerRefId: randomUUID() })).toMatchObject({
      status: 'applied',
    });
    for (const identity of [{ userId: other.base.userId }, { currency: 'EUR' }]) {
      expect(
        await api.win({ ...base, ...identity, amount: '15', providerRefId: randomUUID() }),
      ).toMatchObject({ status: 'refused', reason: 'round_mismatch' });
    }
    expect(await moves()).toHaveLength(1);
    expect(await other.moves()).toEqual([]);
    expect(await balance()).toBe('90.000000000000000000');
    expect(await other.balance()).toBe('100.000000000000000000');
  });

  it('refuses a bet past the player loss limit as a limit refusal and moves nothing', async () => {
    const { base, balance, moves } = await seedCasinoRound(db, '100');
    await db.drizzle.db.insert(ledgerUserLimit).values({
      limitId: randomUUID(),
      userId: base.userId,
      type: 'loss',
      period: 'daily',
      amount: '50',
      currency: 'USD',
      changedAt: new Date(),
    });

    expect(await api.bet({ ...base, amount: '50', providerRefId: randomUUID() })).toMatchObject({
      status: 'applied',
    });
    expect(await api.bet({ ...base, amount: '0.01', providerRefId: randomUUID() })).toEqual({
      status: 'refused',
      reason: 'limit',
    });
    expect(await moves()).toHaveLength(1);
    expect(await balance()).toBe('50.000000000000000000');
  });
});
