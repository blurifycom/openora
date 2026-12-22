import { implement } from '@orpc/server';
import { type OssContext, STAFF_ALLOWED, getUserId, mapErrors } from '@openora/core/server';
import { exchangeRateContract } from '../contract/index.js';
import {
  type ExchangeRateService,
  UnsupportedExchangeCurrencyError,
} from '../service/exchange-rate.service.js';

export function createExchangeRateRouter(exchangeRate: ExchangeRateService) {
  const os = implement(exchangeRateContract).$context<OssContext>();

  return os.router({
    getRate: os.getRate.handler(({ input, context }) => {
      getUserId(context, STAFF_ALLOWED);
      return mapErrors({ BAD_REQUEST: UnsupportedExchangeCurrencyError }, () =>
        exchangeRate.getRate(input.from, input.to),
      );
    }),
    getRates: os.getRates.handler(({ input, context }) => {
      getUserId(context, STAFF_ALLOWED);
      return mapErrors({ BAD_REQUEST: UnsupportedExchangeCurrencyError }, () =>
        exchangeRate.getRates(input.to, input.from),
      );
    }),
  });
}
