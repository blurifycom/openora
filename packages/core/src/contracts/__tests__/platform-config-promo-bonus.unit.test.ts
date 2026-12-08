import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCKED_FUNDS_MESSAGE,
  PromoConfigSchema,
  definePlatformConfig,
  resolvePromoConfig,
} from '../schemas/platform-config.js';
import type { WagerProduct } from '../adapters/wager-context.js';

const bootWith = (excludedProducts: string): unknown =>
  definePlatformConfig(JSON.parse(`{"promo":{"bonus":{"excludedProducts":${excludedProducts}}}}`));

describe('promo.bonus withdrawal config', () => {
  it('forfeits by default and refuses with the generic message', () => {
    const { bonus } = PromoConfigSchema.parse({});
    expect(bonus.withdrawalWhileActive).toBe('forfeit');
    expect(bonus.lockedFundsMessage).toBe(DEFAULT_LOCKED_FUNDS_MESSAGE);
  });

  it('takes the operator mode and message', () => {
    const { bonus } = PromoConfigSchema.parse({
      bonus: { withdrawalWhileActive: 'block', lockedFundsMessage: 'Finish your bonus first' },
    });
    expect(bonus).toMatchObject({
      withdrawalWhileActive: 'block',
      lockedFundsMessage: 'Finish your bonus first',
    });
  });

  it('keeps the default message when only the mode is set', () => {
    const { bonus } = PromoConfigSchema.parse({ bonus: { withdrawalWhileActive: 'block' } });
    expect(bonus.lockedFundsMessage).toBe(DEFAULT_LOCKED_FUNDS_MESSAGE);
  });

  it.each(['hold', '', 'BLOCK', null, 1])('rejects the unknown mode %j', (mode) => {
    expect(() => PromoConfigSchema.parse({ bonus: { withdrawalWhileActive: mode } })).toThrow();
  });
});

describe('promo.bonus.excludedProducts config', () => {
  it('excludes nothing by default', () => {
    expect(PromoConfigSchema.parse({}).bonus.excludedProducts).toEqual([]);
    expect(resolvePromoConfig(undefined).bonus.excludedProducts).toEqual([]);
  });

  it.each<[WagerProduct[]]>([[['pvp', 'live-casino']], [['sportsbook']]])(
    'takes the wager products %j',
    (list) => {
      expect(
        definePlatformConfig({ promo: { bonus: { excludedProducts: list } } }).promo?.bonus
          .excludedProducts,
      ).toEqual(list);
    },
  );

  it('boots with an explicitly empty list', () => {
    expect(
      definePlatformConfig({ promo: { bonus: { excludedProducts: [] } } }).promo?.bonus
        .excludedProducts,
    ).toEqual([]);
  });

  it('resolves the operator list for an integration to read', () => {
    const config = definePlatformConfig({ promo: { bonus: { excludedProducts: ['pvp'] } } });
    expect(resolvePromoConfig(config).bonus.excludedProducts).toEqual(['pvp']);
  });

  it('fails boot on an unknown product and names the field and the allowed values', () => {
    expect(() => bootWith('["poker"]')).toThrow(
      /promo\.bonus\.excludedProducts\.0:.*"casino"\|"live-casino"\|"sportsbook"\|"pvp"/,
    );
  });

  it.each([
    'null',
    '"pvp"',
    '[null]',
    '{"0":"casino"}',
    '5',
    'true',
    '["Casino"]',
    '[""]',
    '["casino",1]',
  ])('fails boot on the malformed list %s', (excludedProducts) => {
    expect(() => bootWith(excludedProducts)).toThrow(/promo\.bonus\.excludedProducts/);
  });
});
