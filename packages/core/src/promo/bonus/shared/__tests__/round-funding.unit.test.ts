import { describe, expect, it } from 'vitest';
import { moneyCompare } from '@openora/core/server';
import { roundPots } from '../round-funding.js';

const row = (bonus: string, cash: string) => ({ bonus, linked: '0', unlinked: '0', free: cash });
const isSame = (pots: readonly string[], expected: readonly string[]) =>
  pots.length === expected.length &&
  pots.every((pot, i) => moneyCompare(pot, expected[i] ?? '0') === 0);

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
