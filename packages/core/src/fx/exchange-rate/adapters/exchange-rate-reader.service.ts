import {
  DrizzleService,
  isPositiveMoney,
  moneyDivide,
  moneyScaleBy,
  createLogger,
  type DrizzleDb,
} from '@openora/core/server';
import type {
  ExchangeRateProvider,
  ExchangeRateQuote,
  ExchangeRateReader,
} from '@openora/core/contracts';
import { MINUTE_MS, createCell, railFor } from '@openora/core/contracts';
import { and, eq, inArray, lte } from 'drizzle-orm';
import { exchangeRateQuote } from '../schema/index.js';

const logger = createLogger('exchange-rate-reader');

const MAX_PROVIDER_CLOCK_SKEW_MS = MINUTE_MS;
const MAX_PLAUSIBLE_RATE = 1e12;
const MAX_FAILURE_ENTRIES = 512;

type StoredQuote = { rate: string; providerAsOf: Date };

type RowReadBatch = { currencies: Set<string>; rows: Promise<Map<string, StoredQuote>> };

export function selectProvider(
  currency: string,
  cryptoProvider: ExchangeRateProvider | undefined,
  fiatProvider: ExchangeRateProvider | undefined,
  cryptoCurrencies?: readonly string[],
): ExchangeRateProvider | undefined {
  return railFor(currency, cryptoCurrencies) === 'crypto' ? cryptoProvider : fiatProvider;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`exchange rate provider timed out fetching ${label}`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export type ExchangeRateReaderServiceDeps = {
  drizzle: DrizzleService;
  pivot: string;
  cryptoProvider?: ExchangeRateProvider;
  fiatProvider?: ExchangeRateProvider;
  cryptoCurrencies?: readonly string[];
  freshTtlMs: number;
  hardMaxAgeMs: number;
  providerTimeoutMs: number;
  failureCooldownMs: number;
};

type ExchangeRateReaderServiceContext = {
  drizzle: DrizzleService;
  pivot: string;
  cryptoProvider?: ExchangeRateProvider;
  fiatProvider?: ExchangeRateProvider;
  cryptoCurrencies?: readonly string[];
  freshTtlMs: number;
  hardMaxAgeMs: number;
  providerTimeoutMs: number;
  failureCooldownMs: number;
  inFlight: Map<string, Promise<ExchangeRateQuote>>;
  legResolution: Map<string, Promise<ExchangeRateQuote | null>>;
  failedUntil: Map<string, number>;
  pendingRowReads: import('@openora/core/contracts').Cell<RowReadBatch | null>;
};

async function getRate(
  deps: ExchangeRateReaderServiceContext,
  from: string,
  to: string,
  tx?: unknown,
): Promise<ExchangeRateQuote | null> {
  const fromCode = from.toUpperCase();
  const toCode = to.toUpperCase();
  if (fromCode === toCode) {
    return { rate: '1.000000000000000000', asOf: new Date().toISOString() };
  }

  const [fromLeg, toLeg] = await Promise.all([
    resolveUsableLeg(deps, fromCode, tx),
    resolveUsableLeg(deps, toCode, tx),
  ]);
  if (!fromLeg || !toLeg) {
    return null;
  }

  const rate = moneyDivide(fromLeg.rate, toLeg.rate);
  const asOf = fromLeg.asOf < toLeg.asOf ? fromLeg.asOf : toLeg.asOf;
  return { rate, asOf };
}

async function convert(
  deps: ExchangeRateReaderServiceContext,
  amount: string,
  from: string,
  to: string,
  tx?: unknown,
): Promise<string | null> {
  const quote = await getRate(deps, from, to, tx);
  if (!quote) {
    return null;
  }
  return moneyScaleBy(amount, quote.rate);
}

async function resolveUsableLeg(
  deps: ExchangeRateReaderServiceContext,
  currency: string,
  tx: unknown,
): Promise<ExchangeRateQuote | null> {
  const leg = await resolveLeg(deps, currency, tx);
  if (!leg || isPositiveMoney(leg.rate)) {
    return leg;
  }
  logger.error(
    { currency, rate: leg.rate, pivot: deps.pivot },
    'exchange rate is not a positive amount; failing closed',
  );
  return null;
}

function resolveLeg(
  deps: ExchangeRateReaderServiceContext,
  currency: string,
  tx: unknown,
): Promise<ExchangeRateQuote | null> {
  if (currency === deps.pivot) {
    return Promise.resolve({ rate: '1.000000000000000000', asOf: new Date().toISOString() });
  }
  if (tx !== undefined) {
    return resolveLegUncached(deps, currency, tx as DrizzleDb);
  }

  const key = `${currency}:${deps.pivot}`;
  const existing = deps.legResolution.get(key);
  if (existing) {
    return existing;
  }

  const attempt = resolveLegUncached(deps, currency, deps.drizzle.db).finally(() => {
    if (deps.legResolution.get(key) === attempt) {
      deps.legResolution.delete(key);
    }
  });
  deps.legResolution.set(key, attempt);
  return attempt;
}

async function resolveLegUncached(
  deps: ExchangeRateReaderServiceContext,
  currency: string,
  db: DrizzleDb,
): Promise<ExchangeRateQuote | null> {
  const row =
    db === deps.drizzle.db
      ? await readPooledRow(deps, currency)
      : await readRow(deps, db, currency);
  const ageMs = row
    ? Math.max(0, Date.now() - row.providerAsOf.getTime())
    : Number.POSITIVE_INFINITY;

  if (row && ageMs < deps.freshTtlMs) {
    return { rate: row.rate, asOf: row.providerAsOf.toISOString() };
  }

  const coolingDown = (deps.failedUntil.get(currency) ?? 0) > Date.now();

  if (row && ageMs < deps.hardMaxAgeMs) {
    if (!coolingDown) {
      void fetchLeg(deps, currency).then(
        (quote) => {
          if (new Date(quote.asOf).getTime() > row.providerAsOf.getTime()) {
            deps.failedUntil.delete(currency);
          } else {
            rememberFailure(deps, currency);
          }
        },
        (err: unknown) => {
          rememberFailure(deps, currency);
          logger.warn(
            { err, currency, pivot: deps.pivot },
            'background exchange rate refresh failed',
          );
        },
      );
    }
    return { rate: row.rate, asOf: row.providerAsOf.toISOString() };
  }

  if (coolingDown) {
    return null;
  }

  try {
    const quote = await fetchLeg(deps, currency);
    deps.failedUntil.delete(currency);
    return quote;
  } catch (err) {
    rememberFailure(deps, currency);
    logger.error(
      { err, currency, pivot: deps.pivot, hadRow: row !== null },
      'exchange rate hard-stale and unavailable; failing closed',
    );
    return null;
  }
}

function rememberFailure(deps: ExchangeRateReaderServiceContext, currency: string): void {
  const now = Date.now();
  for (const [key, until] of deps.failedUntil) {
    if (until <= now) {
      deps.failedUntil.delete(key);
    }
  }
  while (deps.failedUntil.size >= MAX_FAILURE_ENTRIES) {
    const [oldest] = deps.failedUntil.keys();
    if (oldest === undefined) {
      break;
    }
    deps.failedUntil.delete(oldest);
  }
  deps.failedUntil.set(currency, now + deps.failureCooldownMs);
}

async function readPooledRow(
  deps: ExchangeRateReaderServiceContext,
  currency: string,
): Promise<StoredQuote | null> {
  const batch = deps.pendingRowReads.get() ?? openRowReadBatch(deps);
  batch.currencies.add(currency);
  const rows = await batch.rows;
  return rows.get(currency) ?? null;
}

function openRowReadBatch(deps: ExchangeRateReaderServiceContext): RowReadBatch {
  const currencies = new Set<string>();
  const rows = Promise.resolve().then(() => {
    deps.pendingRowReads.set(null);
    return readRows(deps, [...currencies]);
  });
  const batch = { currencies, rows };
  deps.pendingRowReads.set(batch);
  return batch;
}

async function readRows(
  deps: ExchangeRateReaderServiceContext,
  currencies: readonly string[],
): Promise<Map<string, StoredQuote>> {
  const rows = await deps.drizzle.db
    .select({
      currency: exchangeRateQuote.baseCurrency,
      rate: exchangeRateQuote.rate,
      providerAsOf: exchangeRateQuote.providerAsOf,
    })
    .from(exchangeRateQuote)
    .where(
      and(
        inArray(exchangeRateQuote.baseCurrency, currencies),
        eq(exchangeRateQuote.quoteCurrency, deps.pivot),
      ),
    );
  return new Map(rows.map(({ currency, ...row }) => [currency, row]));
}

async function readRow(
  deps: ExchangeRateReaderServiceContext,
  db: DrizzleDb,
  currency: string,
): Promise<StoredQuote | null> {
  const [row] = await db
    .select({
      rate: exchangeRateQuote.rate,
      providerAsOf: exchangeRateQuote.providerAsOf,
    })
    .from(exchangeRateQuote)
    .where(
      and(
        eq(exchangeRateQuote.baseCurrency, currency),
        eq(exchangeRateQuote.quoteCurrency, deps.pivot),
      ),
    );
  return row ?? null;
}

function fetchLeg(
  deps: ExchangeRateReaderServiceContext,
  currency: string,
): Promise<ExchangeRateQuote> {
  const key = `${currency}:${deps.pivot}`;
  const existing = deps.inFlight.get(key);
  if (existing) {
    return existing;
  }

  const attempt = fetchFromProvider(deps, currency).finally(() => {
    if (deps.inFlight.get(key) === attempt) {
      deps.inFlight.delete(key);
    }
  });
  deps.inFlight.set(key, attempt);
  return attempt;
}

async function fetchFromProvider(
  deps: ExchangeRateReaderServiceContext,
  currency: string,
): Promise<ExchangeRateQuote> {
  const provider = selectProvider(
    currency,
    deps.cryptoProvider,
    deps.fiatProvider,
    deps.cryptoCurrencies,
  );
  if (!provider) {
    throw new Error(`no exchange rate provider bound for ${currency}/${deps.pivot}`);
  }

  const quote = await withTimeout(
    provider.getRate(currency, deps.pivot),
    deps.providerTimeoutMs,
    `${currency}/${deps.pivot}`,
  );
  if (!quote) {
    throw new Error(`exchange rate provider returned no quote for ${currency}/${deps.pivot}`);
  }
  assertUsableQuote(deps, currency, quote);

  void persist(deps, currency, quote).catch((err: unknown) => {
    logger.warn({ err, currency, pivot: deps.pivot }, 'exchange rate persist failed');
  });
  return quote;
}

function assertUsableQuote(
  deps: ExchangeRateReaderServiceContext,
  currency: string,
  quote: ExchangeRateQuote,
): void {
  const pair = `${currency}/${deps.pivot}`;
  const rate = Number(quote.rate);
  if (!Number.isFinite(rate) || rate <= 0 || rate > MAX_PLAUSIBLE_RATE) {
    throw new Error(`exchange rate provider returned an out-of-range rate for ${pair}`);
  }
  const asOf = new Date(quote.asOf).getTime();
  if (Number.isNaN(asOf)) {
    throw new Error(`exchange rate provider returned an unparseable timestamp for ${pair}`);
  }
  const now = Date.now();
  if (asOf > now + MAX_PROVIDER_CLOCK_SKEW_MS) {
    throw new Error(`exchange rate provider returned a future timestamp for ${pair}`);
  }
  if (now - asOf >= deps.hardMaxAgeMs) {
    throw new Error(`exchange rate provider returned an already hard-stale quote for ${pair}`);
  }
}

async function persist(
  deps: ExchangeRateReaderServiceContext,
  base: string,
  value: ExchangeRateQuote,
): Promise<void> {
  const providerAsOf = new Date(value.asOf);
  await deps.drizzle.db
    .insert(exchangeRateQuote)
    .values({ baseCurrency: base, quoteCurrency: deps.pivot, rate: value.rate, providerAsOf })
    .onConflictDoUpdate({
      target: [exchangeRateQuote.baseCurrency, exchangeRateQuote.quoteCurrency],
      set: { rate: value.rate, providerAsOf, updatedAt: new Date() },
      setWhere: lte(exchangeRateQuote.providerAsOf, providerAsOf),
    });
}

export function createExchangeRateReaderService(deps: ExchangeRateReaderServiceDeps) {
  const resolved: ExchangeRateReaderServiceContext = {
    inFlight: new Map<string, Promise<ExchangeRateQuote>>(),
    legResolution: new Map<string, Promise<ExchangeRateQuote | null>>(),
    failedUntil: new Map<string, number>(),
    pendingRowReads: createCell<RowReadBatch | null>(null),
    drizzle: deps.drizzle,
    pivot: deps.pivot.toUpperCase(),
    cryptoProvider: deps.cryptoProvider,
    fiatProvider: deps.fiatProvider,
    cryptoCurrencies: deps.cryptoCurrencies,
    freshTtlMs: deps.freshTtlMs,
    hardMaxAgeMs: deps.hardMaxAgeMs,
    providerTimeoutMs: deps.providerTimeoutMs,
    failureCooldownMs: deps.failureCooldownMs,
  };
  return {
    getRate: (from: string, to: string, tx?: unknown) => getRate(resolved, from, to, tx),
    convert: (amount: string, from: string, to: string, tx?: unknown) =>
      convert(resolved, amount, from, to, tx),
  } satisfies ExchangeRateReader;
}

export type ExchangeRateReaderService = ReturnType<typeof createExchangeRateReaderService>;
