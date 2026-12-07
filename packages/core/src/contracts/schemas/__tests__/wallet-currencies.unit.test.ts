import { expect, it } from 'vitest';
import { definePlatformConfig, resolveWalletCurrencies } from '../platform-config.js';

it('joins the default wallet currency and the crypto currencies without duplicates', () => {
  const { wallet } = definePlatformConfig({
    wallet: { defaultCurrency: 'PLN', cryptoCurrencies: ['BTC', 'PLN'] },
  });

  expect(resolveWalletCurrencies(wallet)).toEqual(['PLN', 'BTC']);
  expect(resolveWalletCurrencies(undefined)).toEqual(expect.arrayContaining(['BTC', 'USDT']));
});
