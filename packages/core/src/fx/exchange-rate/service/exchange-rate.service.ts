import { type ExchangeRateReader } from '@openora/core/contracts';
import { createDomainError, mapConcurrent } from '@openora/core/server';

const GET_RATES_CONCURRENCY = 8;

export const UnsupportedExchangeCurrencyError = createDomainError<[currency: string]>(
  'UnsupportedExchangeCurrencyError',
  (currency) => `Currency is not offered by this operator: ${currency}`,
);

type ExchangeRateServiceDeps = {
  reader: ExchangeRateReader;
  supported: ReadonlySet<string>;
};

function getRate(deps: ExchangeRateServiceDeps, from: string, to: string) {
  assertSupported(deps, from);
  assertSupported(deps, to);
  return deps.reader.getRate(from, to);
}

function getRates(deps: ExchangeRateServiceDeps, to: string, from: readonly string[]) {
  assertSupported(deps, to);
  return mapConcurrent(from, GET_RATES_CONCURRENCY, async (currency) => ({
    from: currency,
    quote: isSupported(deps, currency) ? await deps.reader.getRate(currency, to) : null,
  }));
}

function isSupported(deps: ExchangeRateServiceDeps, currency: string): boolean {
  return deps.supported.has(currency.toUpperCase());
}

function assertSupported(deps: ExchangeRateServiceDeps, currency: string): void {
  if (!isSupported(deps, currency)) {
    throw new UnsupportedExchangeCurrencyError(currency);
  }
}

export function createExchangeRateService(
  reader: ExchangeRateReader,
  supportedCurrencies: readonly string[],
) {
  const deps: ExchangeRateServiceDeps = {
    reader,
    supported: new Set(supportedCurrencies.map((c) => c.toUpperCase())),
  };
  return {
    getRate: (from: string, to: string) => getRate(deps, from, to),
    getRates: (to: string, from: readonly string[]) => getRates(deps, to, from),
  };
}

export type ExchangeRateService = ReturnType<typeof createExchangeRateService>;
