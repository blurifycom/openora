import { DRIZZLE, createLogger, mapConcurrent } from '@openora/core/server';
import type { CoreTokenCatalog, Plugin, TypedContainer } from '@openora/core/server';
import {
  MINUTE_MS,
  CRYPTO_EXCHANGE_RATE_PROVIDER,
  FIAT_EXCHANGE_RATE_PROVIDER,
  EXCHANGE_RATE_READER,
  PLATFORM_CONFIG,
  JOB_QUEUE,
  DEFAULT_CRYPTO_CURRENCIES,
  resolveDisplayCurrencies,
  resolveExchangeRatePivot,
  queue,
  createCell,
} from '@openora/core/contracts';
import * as z from 'zod';
import { createExchangeRateService } from './service/exchange-rate.service.js';
import { createExchangeRateRouter } from './router/index.js';
import {
  createExchangeRateReaderService,
  type ExchangeRateReaderService,
} from './adapters/exchange-rate-reader.service.js';

const logger = createLogger('exchange-rate');

const DEFAULT_FRESH_TTL_MS = MINUTE_MS;
const DEFAULT_HARD_MAX_AGE_MS = 15 * MINUTE_MS;
const DEFAULT_PROVIDER_TIMEOUT_MS = 2_000;
const DEFAULT_FAILURE_COOLDOWN_MS = 30_000;

const RATE_WARM_QUEUE = queue('exchange-rate-warm');
const RateWarmJobSchema = z.object({});
const WARM_INTERVAL_MS = 30_000;
const WARM_CONCURRENCY = 4;

type WarmUp = {
  reader: ExchangeRateReaderService;
  pivot: string;
  currencies: readonly string[];
};

export default {
  id: 'exchange-rate',
  register(ctx) {
    const warmUp = createCell<WarmUp | null>(null);

    ctx.provide(EXCHANGE_RATE_READER, (c: TypedContainer<CoreTokenCatalog>) => {
      const platformConfig = c.get(PLATFORM_CONFIG);
      const exchangeRateConfig = platformConfig.exchangeRate;
      const service = createExchangeRateReaderService({
        drizzle: c.get(DRIZZLE),
        pivot: resolveExchangeRatePivot(exchangeRateConfig),
        cryptoProvider: c.has(CRYPTO_EXCHANGE_RATE_PROVIDER)
          ? c.get(CRYPTO_EXCHANGE_RATE_PROVIDER)
          : undefined,
        fiatProvider: c.has(FIAT_EXCHANGE_RATE_PROVIDER)
          ? c.get(FIAT_EXCHANGE_RATE_PROVIDER)
          : undefined,
        cryptoCurrencies: platformConfig.wallet?.cryptoCurrencies,
        freshTtlMs: exchangeRateConfig?.freshTtlMs ?? DEFAULT_FRESH_TTL_MS,
        hardMaxAgeMs: exchangeRateConfig?.hardMaxAgeMs ?? DEFAULT_HARD_MAX_AGE_MS,
        providerTimeoutMs: exchangeRateConfig?.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS,
        failureCooldownMs: exchangeRateConfig?.failureCooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS,
      });
      const pivot = resolveExchangeRatePivot(exchangeRateConfig);
      const currencies = [
        ...new Set(
          [
            ...(platformConfig.wallet?.cryptoCurrencies ?? DEFAULT_CRYPTO_CURRENCIES),
            ...resolveDisplayCurrencies(platformConfig.displayCurrencies),
          ]
            .map((code) => code.toUpperCase())
            .filter((code) => code !== pivot),
        ),
      ];
      warmUp.set({ reader: service, pivot, currencies });
      return service;
    });

    ctx.jobs.worker({
      queue: RATE_WARM_QUEUE,
      schema: RateWarmJobSchema,
      handler: async () => {
        const warm = warmUp.get();
        if (!warm) {
          throw new Error('exchange rate warm-up: reader not constructed yet');
        }
        const { reader, pivot, currencies } = warm;
        await mapConcurrent(currencies, WARM_CONCURRENCY, async (currency) => {
          try {
            await reader.getRate(currency, pivot);
          } catch (err) {
            logger.warn({ err, currency }, 'exchange rate warm-up failed');
          }
        });
      },
    });

    ctx.routers.add('exchangeRate', (c, options) => {
      const platformConfig = c.get(PLATFORM_CONFIG);
      const supported = [
        ...resolveDisplayCurrencies(platformConfig.displayCurrencies),
        resolveExchangeRatePivot(platformConfig.exchangeRate),
      ];

      const jobQueue = c.get(JOB_QUEUE);
      if (options?.mounted !== false) {
        void jobQueue
          .schedule(RATE_WARM_QUEUE, 'exchange-rate-warm.cron', {}, { everyMs: WARM_INTERVAL_MS })
          .catch((err) => logger.error({ err }, 'exchange-rate-warm schedule failed'));
      }

      return createExchangeRateRouter(
        createExchangeRateService(c.get(EXCHANGE_RATE_READER), supported),
      );
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
