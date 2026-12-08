import { describe, expect, it } from 'vitest';
import { definePlatformConfig } from '../schemas/platform-config.js';

const bootWith = (excludedProducts: string): unknown =>
  definePlatformConfig(JSON.parse(`{"promo":{"bonus":{"excludedProducts":${excludedProducts}}}}`));

describe('promo.bonus.excludedProducts hostile values', () => {
  it.each(['null', '{"0":"casino"}', '5', 'true', '["Casino"]', '[""]', '["casino",1]'])(
    'fails boot on %s and names the field',
    (value) => {
      expect(() => bootWith(value)).toThrow(/promo\.bonus\.excludedProducts/);
    },
  );

  it('names the allowed values for an unknown product', () => {
    expect(() => bootWith('["casino","poker"]')).toThrow(
      /excludedProducts\.1:.*"casino"\|"live-casino"\|"sportsbook"\|"pvp"/,
    );
  });

  it('accepts an empty list', () => {
    expect(definePlatformConfig({ promo: { bonus: { excludedProducts: [] } } })).toBeDefined();
  });
});
