import type { WagerProduct } from '@openora/core/contracts';

const REAL_MONEY_ONLY_PRODUCTS = ['sportsbook'] as const satisfies readonly WagerProduct[];

export const isRealMoneyOnlyProduct = (product: WagerProduct): boolean =>
  REAL_MONEY_ONLY_PRODUCTS.some((p) => p === product);
