import { describe, expect, it } from 'vitest';
import { moneyAdd, moneyCompare } from '@openora/core/server';
import { roundPots } from '../round-funding.js';

const row = (bonus: string, cash: string) => ({ bonus, linked: '0', unlinked: '0', free: cash });
const isSame = (pots: readonly string[], expected: readonly string[]) =>
  pots.length === expected.length &&
  pots.every((pot, i) => moneyCompare(pot, expected[i] ?? '0') === 0);

describe('roundPots', () => {
  it('keeps own cash next to the funds of each grant', () => {
    expect(isSame(roundPots([row('4', '6')], '5'), ['4', '0', '0', '6', '5'])).toBe(true);
  });

  it('takes cash returned beyond a closed grant off the cash of the other grants', () => {
    const pots = roundPots([row('0', '0'), row('7.5', '3.75')], '-1.25');

    expect(isSame(pots, ['0', '7.5', '0', '0', '0', '0', '0', '2.5', '0'])).toBe(true);
    expect(moneyCompare(pots.reduce(moneyAdd), '10')).toBe(0);
  });

  it('never takes the excess off bonus funds', () => {
    expect(isSame(roundPots([row('4', '1')], '-3'), ['4', '0', '0', '0', '0'])).toBe(true);
  });
});
