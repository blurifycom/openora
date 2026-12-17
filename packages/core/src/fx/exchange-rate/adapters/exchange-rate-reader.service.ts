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
import { MINUTE_MS, railFor } from '@openora/core/contracts';
import { and, eq, inArray, lte } from 'drizzle-orm';
import { exchangeRateQuote } from '../schema/index.js';

const logger = createLogger('exchange-rate-reader');

const MAX_PROVIDER_CLOCK_SKEW_MS = MINUTE_MS;
const MAX_PLAUSIBLE_RATE = 1e12;
const MAX_FAILURE_ENTRIES = 512;

type StoredQuote = { rate: string; providerAsOf: Date };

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

export class ExchangeRateReaderService implements ExchangeRateReader {
  private readonly drizzle: DrizzleService;
  private readonly pivot: string;
  private readonly cryptoProvider?: ExchangeRateProvider;
  private readonly fiatProvider?: ExchangeRateProvider;
  private readonly cryptoCurrencies?: readonly string[];
  private readonly freshTtlMs: number;
  private readonly hardMaxAgeMs: number;
  private readonly providerTimeoutMs: number;
  private readonly failureCooldownMs: number;
  private readonly inFlight = new Map<string, Promise<ExchangeRateQuote>>();
  private readonly legResolution = new Map<string, Promise<ExchangeRateQuote | null>>();
  private readonly failedUntil = new Map<string, number>();
  private pendingRowReads: {
    currencies: Set<string>;
    rows: Promise<Map<string, StoredQuote>>;
  } | null = null;

  constructor(deps: ExchangeRateReaderServiceDeps) {
    this.drizzle = deps.drizzle;
    this.pivot = deps.pivot.toUpperCase();
    this.cryptoProvider = deps.cryptoProvider;
    this.fiatProvider = deps.fiatProvider;
    this.cryptoCurrencies = deps.cryptoCurrencies;
    this.freshTtlMs = deps.freshTtlMs;
    this.hardMaxAgeMs = deps.hardMaxAgeMs;
    this.providerTimeoutMs = deps.providerTimeoutMs;
    this.failureCooldownMs = deps.failureCooldownMs;
  }

  async getRate(from: string, to: string, tx?: unknown): Promise<ExchangeRateQuote | null> {
    const fromCode = from.toUpperCase();
    const toCode = to.toUpperCase();
    if (fromCode === toCode) {
      return { rate: '1.000000000000000000', asOf: new Date().toISOString() };
    }

    const [fromLeg, toLeg] = await Promise.all([
      this.resolveUsableLeg(fromCode, tx),
      this.resolveUsableLeg(toCode, tx),
    ]);
    if (!fromLeg || !toLeg) {
      return null;
    }

    const rate = moneyDivide(fromLeg.rate, toLeg.rate);
    const asOf = fromLeg.asOf < toLeg.asOf ? fromLeg.asOf : toLeg.asOf;
    return { rate, asOf };
  }

  async convert(amount: string, from: string, to: string, tx?: unknown): Promise<string | null> {
    const quote = await this.getRate(from, to, tx);
    if (!quote) {
      return null;
    }
    return moneyScaleBy(amount, quote.rate);
  }

  private async resolveUsableLeg(currency: string, tx: unknown): Promise<ExchangeRateQuote | null> {
    const leg = await this.resolveLeg(currency, tx);
    if (!leg || isPositiveMoney(leg.rate)) {
      return leg;
    }
    logger.error(
      { currency, rate: leg.rate, pivot: this.pivot },
      'exchange rate is not a positive amount; failing closed',
    );
    return null;
  }

  private resolveLeg(currency: string, tx: unknown): Promise<ExchangeRateQuote | null> {
    if (currency === this.pivot) {
      return Promise.resolve({ rate: '1.000000000000000000', asOf: new Date().toISOString() });
    }
    if (tx !== undefined) {
      return this.resolveLegUncached(currency, tx as DrizzleDb);
    }

    const key = `${currency}:${this.pivot}`;
    const existing = this.legResolution.get(key);
    if (existing) {
      return existing;
    }

    const attempt = this.resolveLegUncached(currency, this.drizzle.db).finally(() => {
      if (this.legResolution.get(key) === attempt) {
        this.legResolution.delete(key);
      }
    });
    this.legResolution.set(key, attempt);
    return attempt;
  }

  private async resolveLegUncached(
    currency: string,
    db: DrizzleDb,
  ): Promise<ExchangeRateQuote | null> {
    const row =
      db === this.drizzle.db
        ? await this.readPooledRow(currency)
        : await this.readRow(db, currency);
    const ageMs = row
      ? Math.max(0, Date.now() - row.providerAsOf.getTime())
      : Number.POSITIVE_INFINITY;

    if (row && ageMs < this.freshTtlMs) {
      return { rate: row.rate, asOf: row.providerAsOf.toISOString() };
    }

    const coolingDown = (this.failedUntil.get(currency) ?? 0) > Date.now();

    if (row && ageMs < this.hardMaxAgeMs) {
      if (!coolingDown) {
        void this.fetchLeg(currency).then(
          (quote) => {
            if (new Date(quote.asOf).getTime() > row.providerAsOf.getTime()) {
              this.failedUntil.delete(currency);
            } else {
              this.rememberFailure(currency);
            }
          },
          (err: unknown) => {
            this.rememberFailure(currency);
            logger.warn(
              { err, currency, pivot: this.pivot },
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
      const quote = await this.fetchLeg(currency);
      this.failedUntil.delete(currency);
      return quote;
    } catch (err) {
      this.rememberFailure(currency);
      logger.error(
        { err, currency, pivot: this.pivot, hadRow: row !== null },
        'exchange rate hard-stale and unavailable; failing closed',
      );
      return null;
    }
  }

  private rememberFailure(currency: string): void {
    const now = Date.now();
    for (const [key, until] of this.failedUntil) {
      if (until <= now) {
        this.failedUntil.delete(key);
      }
    }
    while (this.failedUntil.size >= MAX_FAILURE_ENTRIES) {
      const [oldest] = this.failedUntil.keys();
      if (oldest === undefined) {
        break;
      }
      this.failedUntil.delete(oldest);
    }
    this.failedUntil.set(currency, now + this.failureCooldownMs);
  }

  private async readPooledRow(currency: string): Promise<StoredQuote | null> {
    if (!this.pendingRowReads) {
      const currencies = new Set<string>();
      const rows = Promise.resolve().then(() => {
        this.pendingRowReads = null;
        return this.readRows([...currencies]);
      });
      this.pendingRowReads = { currencies, rows };
    }
    this.pendingRowReads.currencies.add(currency);
    const rows = await this.pendingRowReads.rows;
    return rows.get(currency) ?? null;
  }

  private async readRows(currencies: readonly string[]): Promise<Map<string, StoredQuote>> {
    const rows = await this.drizzle.db
      .select({
        currency: exchangeRateQuote.baseCurrency,
        rate: exchangeRateQuote.rate,
        providerAsOf: exchangeRateQuote.providerAsOf,
      })
      .from(exchangeRateQuote)
      .where(
        and(
          inArray(exchangeRateQuote.baseCurrency, currencies),
          eq(exchangeRateQuote.quoteCurrency, this.pivot),
        ),
      );
    return new Map(rows.map(({ currency, ...row }) => [currency, row]));
  }

  private async readRow(db: DrizzleDb, currency: string): Promise<StoredQuote | null> {
    const [row] = await db
      .select({
        rate: exchangeRateQuote.rate,
        providerAsOf: exchangeRateQuote.providerAsOf,
      })
      .from(exchangeRateQuote)
      .where(
        and(
          eq(exchangeRateQuote.baseCurrency, currency),
          eq(exchangeRateQuote.quoteCurrency, this.pivot),
        ),
      );
    return row ?? null;
  }

  private fetchLeg(currency: string): Promise<ExchangeRateQuote> {
    const key = `${currency}:${this.pivot}`;
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }

    const attempt = this.fetchFromProvider(currency).finally(() => {
      if (this.inFlight.get(key) === attempt) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, attempt);
    return attempt;
  }

  private async fetchFromProvider(currency: string): Promise<ExchangeRateQuote> {
    const provider = selectProvider(
      currency,
      this.cryptoProvider,
      this.fiatProvider,
      this.cryptoCurrencies,
    );
    if (!provider) {
      throw new Error(`no exchange rate provider bound for ${currency}/${this.pivot}`);
    }

    const quote = await withTimeout(
      provider.getRate(currency, this.pivot),
      this.providerTimeoutMs,
      `${currency}/${this.pivot}`,
    );
    if (!quote) {
      throw new Error(`exchange rate provider returned no quote for ${currency}/${this.pivot}`);
    }
    this.assertUsableQuote(currency, quote);

    void this.persist(currency, quote).catch((err: unknown) => {
      logger.warn({ err, currency, pivot: this.pivot }, 'exchange rate persist failed');
    });
    return quote;
  }

  private assertUsableQuote(currency: string, quote: ExchangeRateQuote): void {
    const pair = `${currency}/${this.pivot}`;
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
    if (now - asOf >= this.hardMaxAgeMs) {
      throw new Error(`exchange rate provider returned an already hard-stale quote for ${pair}`);
    }
  }

  private async persist(base: string, value: ExchangeRateQuote): Promise<void> {
    const providerAsOf = new Date(value.asOf);
    await this.drizzle.db
      .insert(exchangeRateQuote)
      .values({ baseCurrency: base, quoteCurrency: this.pivot, rate: value.rate, providerAsOf })
      .onConflictDoUpdate({
        target: [exchangeRateQuote.baseCurrency, exchangeRateQuote.quoteCurrency],
        set: { rate: value.rate, providerAsOf, updatedAt: new Date() },
        setWhere: lte(exchangeRateQuote.providerAsOf, providerAsOf),
      });
  }
}
