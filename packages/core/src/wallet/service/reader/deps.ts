import type { ExchangeRateReader } from '@openora/core/contracts';
import { DrizzleService, type DrizzleDb } from '@openora/core/server';
import { pricedInPivot } from '../shared/priced-in-pivot.js';
import type { WalletTurnoverDeps } from '../turnover/deps.js';

type CurrencyTotal = { currency: string; total: string | null };

export type WalletReaderServiceDeps = {
  drizzle: DrizzleService;
  defaultCurrency?: string;
  exchangeRateReader?: ExchangeRateReader;
  pivotCurrency: string;
  turnover?: () => WalletTurnoverDeps;
};

export type WalletReaderDeps = {
  drizzle: DrizzleService;
  defaultCurrency: string | undefined;
  exchangeRateReader: ExchangeRateReader | undefined;
  pivotCurrency: string;
  turnover: (() => WalletTurnoverDeps) | undefined;
};

export function createWalletReaderDeps(deps: WalletReaderServiceDeps): WalletReaderDeps {
  return {
    turnover: deps.turnover,
    drizzle: deps.drizzle,
    defaultCurrency: deps.defaultCurrency,
    exchangeRateReader: deps.exchangeRateReader,
    pivotCurrency: deps.pivotCurrency,
  };
}

export function readerDb(deps: WalletReaderDeps, tx?: unknown): DrizzleDb {
  return tx === undefined ? deps.drizzle.db : (tx as DrizzleDb);
}

export function pricedTotal(
  deps: WalletReaderDeps,
  rows: readonly CurrencyTotal[],
): Promise<string | null> {
  return pricedInPivot(rows, deps.pivotCurrency, deps.exchangeRateReader);
}
