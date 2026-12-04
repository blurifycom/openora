import { describe, expect, it } from 'vitest';
import { SetRankLadderInputSchema } from '../index.js';

const tier = {
  key: 'gold',
  name: 'Gold',
  wagerThreshold: '0',
  rakebackPercent: '60',
  dailyBonus: null,
  weeklyBonus: null,
  monthlyBonus: null,
  levelUpBonus: null,
  dailyBonusPercent: '40',
};

const ladder = (overrides: Record<string, string | null>) =>
  SetRankLadderInputSchema.safeParse({ currency: 'USD', tiers: [{ ...tier, ...overrides }] });

describe('SetRankLadderInputSchema net loss percents', () => {
  it.each([
    ['all absent', {}],
    [
      'all null',
      { dailyNetLossPercent: null, weeklyNetLossPercent: null, monthlyNetLossPercent: null },
    ],
    ['two decimals', { dailyNetLossPercent: '1.55' }],
    ['the full net loss', { weeklyNetLossPercent: '100' }],
    ['beside a house edge share already at 100', { monthlyNetLossPercent: '50' }],
  ])('accepts %s', (_name, overrides) => {
    expect(ladder(overrides).success).toBe(true);
  });

  it.each([
    ['zero', { dailyNetLossPercent: '0' }],
    ['zero with decimals', { weeklyNetLossPercent: '0.00' }],
    ['over 100', { monthlyNetLossPercent: '100.01' }],
    ['three decimals', { dailyNetLossPercent: '1.555' }],
    ['negative', { dailyNetLossPercent: '-1' }],
  ])('refuses %s', (_name, overrides) => {
    expect(ladder(overrides).success).toBe(false);
  });
});
