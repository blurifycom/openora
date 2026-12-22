import {
  LEDGER_PLAY_ELIGIBILITY,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY,
  resolvePromoConfig,
} from '@openora/core/contracts';
import {
  createLogger,
  optionalPort,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';

export type BonusContainer = TypedContainer<CoreTokenCatalog>;
export type BonusPluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

export const bonusLogger = createLogger('promo-bonus');

export function bonusConfigOf(c: BonusContainer) {
  return resolvePromoConfig(optionalPort(c, PLATFORM_CONFIG)).bonus;
}

export function bonusPlayEligibilityOf(c: BonusContainer) {
  return c.has(LEDGER_PLAY_ELIGIBILITY) ? c.get(LEDGER_PLAY_ELIGIBILITY) : c.get(PLAY_ELIGIBILITY);
}
