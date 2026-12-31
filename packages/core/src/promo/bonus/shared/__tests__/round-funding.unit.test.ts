import { describe, expect, it } from 'vitest';
import { moneyCompare } from '@openora/core/server';
import { openBetFunding, roundPots, type MoveEntry } from '../round-funding.js';

const row = (bonus: string, cash: string) => ({ bonus, linked: '0', unlinked: '0', free: cash });
const isSame = (pots: readonly string[] | null, expected: readonly string[]) =>
  pots !== null &&
  pots.length === expected.length &&
  pots.every((pot, i) => moneyCompare(pot, expected[i] ?? '0') === 0);

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const stake = {
  grantId: 'grant',
  realStake: '0',
  unlinkedStake: '0',
  linkedStake: '0',
  credited: '0',
  realReturned: '0',
  unlinkedReturned: '0',
  linkedReturned: '0',
  returnedWhileLive: '0',
};
const bonusEntry = (
  type: MoveEntry['type'],
  walletTransactionId: string,
  minute: number,
  bonusAmount: string,
): MoveEntry => ({
  type,
  grantId: 'grant',
  bonusAmount,
  realAmount: '0',
  unlinkedAmount: '0',
  linkedAmount: '0',
  walletTransactionId,
  createdAt: at(minute),
});

describe('openBetFunding', () => {
  it('returns the oldest open bet whatever the order of the bets', () => {
    const bets = [
      { transactionId: 'cash', amount: '10', placedAt: at(2) },
      { transactionId: 'bonus', amount: '10', placedAt: at(1) },
    ];

    const funding = openBetFunding(
      '10',
      { bets, refunds: [] },
      [bonusEntry('stake', 'bonus', 1, '-10')],
      {
        stakes: [{ ...stake, bonusStake: '10', bonusReturned: '0' }],
        pots: ['10', '0', '0', '0', '10'],
      },
    );

    expect(isSame(funding, ['10', '0', '0', '0', '0'])).toBe(true);
  });

  it('replays the refunds by time whatever their order', () => {
    const bets = [
      { transactionId: 'other', amount: '20', placedAt: at(0) },
      { transactionId: 'first', amount: '10', placedAt: at(1) },
      { transactionId: 'second', amount: '10', placedAt: at(4) },
      { transactionId: 'cash', amount: '10', placedAt: at(6) },
    ];
    const refund = { amount: '10', outstandingAfter: '20', reversedTransactionId: null };
    const refunds = [
      { ...refund, transactionId: 'second-refund', placedAt: at(5) },
      { ...refund, transactionId: 'first-refund', placedAt: at(3) },
    ];
    const entries = [
      bonusEntry('stake', 'other', 0, '-20'),
      bonusEntry('stake', 'first', 1, '-10'),
      bonusEntry('reversal', 'first-refund', 3, '10'),
      bonusEntry('stake', 'second', 4, '-10'),
      bonusEntry('reversal', 'second-refund', 5, '10'),
    ];

    const funding = openBetFunding('10', { bets, refunds }, entries, {
      stakes: [{ ...stake, bonusStake: '40', bonusReturned: '20' }],
      pots: ['20', '0', '0', '0', '10'],
    });

    expect(isSame(funding, ['0', '0', '0', '0', '10'])).toBe(true);
  });
});

describe('roundPots', () => {
  it('counts what no grant accounts for as own cash', () => {
    expect(isSame(roundPots([row('4', '6')], '15'), ['4', '0', '0', '6', '5'])).toBe(true);
  });

  it('never counts more than the round has outstanding when a grant returned too much', () => {
    const pots = roundPots([row('-2', '0'), row('3', '1')], '10');

    expect(isSame(pots, ['0', '3', '0', '0', '0', '0', '0', '1', '6'])).toBe(true);
  });

  it('keeps the funds of each grant when the caller gives a smaller amount', () => {
    expect(isSame(roundPots([row('5', '5')], '4'), ['5', '0', '0', '5', '0'])).toBe(true);
  });
});
