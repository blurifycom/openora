import * as z from 'zod';
import {
  LEDGER_PLAY_ELIGIBILITY,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY,
  resolvePromoConfig,
  resolveWalletDefaultCurrency,
  UuidSchema,
} from '@openora/core/contracts';
import {
  createLogger,
  optionalPort,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';

export type GamificationContainer = TypedContainer<CoreTokenCatalog>;

export type GamificationPluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

export const gamificationLogger = createLogger('promo-gamification');

export const EmptyJobSchema = z.object({});

export const AutoPayoutJobSchema = z.object({ userId: UuidSchema });

export const FORFEIT_JOB_RETRY = {
  attempts: 5,
  backoff: { type: 'exponential', delayMs: 1000 },
} as const;

export type LateBound<T> = ReturnType<typeof lateBound<T>>;

export function lateBound<T>() {
  let value: T | null = null;
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
      return next;
    },
  };
}

export const promoConfig = (c: GamificationContainer) =>
  resolvePromoConfig(optionalPort(c, PLATFORM_CONFIG));

export const payoutCurrencyOf = (c: GamificationContainer) =>
  resolveWalletDefaultCurrency(optionalPort(c, PLATFORM_CONFIG)?.wallet);

export const playEligibilityReader = (c: GamificationContainer) => {
  if (c.has(LEDGER_PLAY_ELIGIBILITY)) {
    return c.get(LEDGER_PLAY_ELIGIBILITY);
  }
  return optionalPort(c, PLAY_ELIGIBILITY);
};
